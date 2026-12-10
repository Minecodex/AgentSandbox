use crate::{
    base::*,
    environments::{allocate, origin},
};
use asb_protocol::{Submit, new_id};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use sqlx::Row;
use std::collections::BTreeMap;
pub async fn submit(
    State(a): State<App>,
    Path(p): Path<String>,
    h: HeaderMap,
    Json(req): Json<Submit>,
) -> Api<(StatusCode, Json<Value>)> {
    scope(&a, &h, &p).await?;
    let k = key(&h)?;
    let result = logged(&a, &p, &k, &h, req, false).await;
    Ok((StatusCode::ACCEPTED, data(result?)))
}
pub async fn check(
    State(a): State<App>,
    Path(p): Path<String>,
    h: HeaderMap,
    Json(req): Json<Submit>,
) -> Api<Json<Value>> {
    scope(&a, &h, &p).await?;
    Ok(data(logged(&a, &p, &key(&h)?, &h, req, true).await?))
}
async fn logged(a: &App, p: &str, k: &str, h: &HeaderMap, req: Submit, dry: bool) -> Api<Value> {
    let session = req.session_id.clone();
    let name = req.call.kind.clone();
    let labels = json!(req.call.labels);
    let session_labels = req.session_labels.as_ref().map(|v| json!(v));
    match admit(a, p, k, h, req, dry).await {
        Err(mut error) if asb_protocol::safe_id(&session) => {
            let id = new_id();
            let mut tx = transaction(a).await?;
            crate::retention::prepare(&mut tx, p, &session).await?;
            touch(&mut tx, p, &session, session_labels).await?;
            sqlx::query("INSERT INTO asb_rejections(id,project,session,step_key,reason,intent,operation_name,labels) VALUES($1,$2,$3,$4,$5,$6,$7,$8)").bind(&id).bind(p).bind(&session).bind(k).bind(error.code).bind(if dry{"check"}else{"dispatch"}).bind(name).bind(labels).execute(&mut *tx).await?;
            tx.commit().await?;
            error.request_id = Some(id);
            Err(error)
        }
        result => result,
    }
}
async fn admit(a: &App, p: &str, k: &str, h: &HeaderMap, req: Submit, dry: bool) -> Api<Value> {
    req.validate().map_err(|_| Problem::bad())?;
    let parent = h.get("traceparent").map(|v| v.to_str().unwrap_or(""));
    let trace = asb_protocol::trace(parent).map_err(|_| Problem::bad())?;
    let sig = req.fingerprint();
    let mut tx = transaction(a).await?;
    crate::retention::prepare(&mut tx, p, &req.session_id).await?;
    if let Some(row) = sqlx::query("SELECT id,signature FROM asb_ops WHERE project=$1 AND key=$2")
        .bind(p)
        .bind(k)
        .fetch_optional(&mut *tx)
        .await?
    {
        if row.get::<String, _>("signature") != sig {
            return Err(Problem::conflict());
        }
        let id: String = row.get("id");
        tx.rollback().await?;
        return read(a, p, &id).await;
    }
    let cfg: Value = sqlx::query_scalar("SELECT config FROM asb_projects WHERE id=$1 AND enabled")
        .bind(p)
        .fetch_one(&mut *tx)
        .await?;
    let mut required = req.required_evidence.clone();
    if let Some(extra) = cfg["required_evidence"].as_array() {
        required.extend(extra.iter().filter_map(Value::as_str).map(str::to_owned));
    }
    required.sort();
    required.dedup();
    let once = req.environment["mode"] != "connect";
    let env = if once {
        let mut target = req.environment.clone();
        if let Some(call_policy) = &req.network {
            target["network"] =
                asb_protocol::network::intersection(&target["network"], call_policy)
                    .map_err(|_| Problem::bad())?;
        }
        allocate(
            &mut tx,
            p,
            &format!("once/{k}"),
            &req.session_id,
            &target,
            true,
            &required,
        )
        .await?
    } else {
        str_at(&req.environment, "sandbox_id")?.to_string()
    };
    let row=sqlx::query("SELECT e.*,m.enabled AS permitted,m.report,coalesce(m.heartbeat>now()-interval '30 seconds',false) AS online,e.expires>now() AS live FROM asb_env e JOIN asb_managers m ON m.id=e.manager WHERE e.id=$1 AND e.project=$2").bind(&env).bind(p).fetch_one(&mut *tx).await?;
    let manager: String = row.get("manager");
    let spec: Value = row.get("spec");
    let report: Value = row.get("report");
    if !allowed(&cfg, &manager) || !row.get::<bool, _>("permitted") {
        return Err(Problem::forbidden());
    }
    if !row.get::<bool, _>("online") {
        return Err(Problem::new(
            503,
            "ManagerOffline",
            "Selected manager is offline",
            "管理器离线",
        ));
    }
    if (row.get::<String, _>("state") != "running" && !once) || !row.get::<bool, _>("live") {
        return Err(Problem::conflict());
    }
    if let Some(net) = &req.network {
        let effective = asb_protocol::network::intersection(&spec["network"], net)
            .map_err(|_| Problem::bad())?;
        if effective != spec["network"] {
            return Err(Problem::unsupported());
        }
    }
    if req.call.kind == "terminal.open" && !has(&report, "pty") {
        return Err(Problem::unsupported());
    }
    if required.iter().any(|k| !has(&report, k))
        || (!has(&report, "files")
            && (req.call.kind.starts_with("files.") || req.outputs.iter().any(|o| o.required)))
        || (req.call.background && !has(&report, "background"))
        || (req.run_timeout_ms.is_some() && !has(&report, "interrupt"))
    {
        return Err(Problem::unsupported());
    }
    if req.call.kind == "shell.run" {
        let valid: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM asb_shells WHERE env=$1 AND id=$2 AND state='open')",
        )
        .bind(&env)
        .bind(&req.call.shell_session_id)
        .fetch_one(&mut *tx)
        .await?;
        if !valid {
            return Err(Problem::conflict());
        }
    }
    let busy:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM asb_ops o JOIN asb_env b ON b.id=o.env WHERE o.project=$2 AND b.spec->>'workspace_key'=$1 AND (o.state IN ('waiting','provisioning','unknown') OR o.state='running' AND (NOT o.background OR o.native IS NULL)))").bind(spec["workspace_key"].as_str()).bind(p).fetch_one(&mut *tx).await?;
    let uncertain:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM asb_ops o JOIN asb_env b ON b.id=o.env WHERE o.project=$2 AND b.spec->>'workspace_key'=$1 AND o.state='unknown')").bind(spec["workspace_key"].as_str()).bind(p).fetch_one(&mut *tx).await?;
    if uncertain {
        return Err(Problem::new(
            409,
            "OutcomeUnconfirmed",
            "Previous command outcome is unconfirmed",
            "前序命令结果待核对",
        ));
    }
    let slots = crate::initialization::slots(&mut tx, p, &env).await?;
    if !busy && slots >= cfg["parallel"].as_i64().unwrap_or(8) {
        return Err(Problem::new(
            429,
            "ConcurrencyLimit",
            "Project concurrency exhausted",
            "项目并发已满",
        ));
    }
    if busy && req.wait_timeout_ms == Some(0) {
        return Err(Problem::new(
            409,
            "WorkspaceBusy",
            "Workspace is busy",
            "工作区忙碌",
        ));
    }
    if dry {
        tx.rollback().await?;
        return Ok(json!({"admissible":true,"would_queue":busy}));
    }
    let id = new_id();
    let attempt = new_id();
    let session_labels = req.session_labels.as_ref().map(|v| json!(v));
    touch(&mut tx, p, &req.session_id, session_labels).await?;
    let labels: Value =
        sqlx::query_scalar("SELECT labels FROM asb_sessions WHERE project=$1 AND id=$2")
            .bind(p)
            .bind(&req.session_id)
            .fetch_one(&mut *tx)
            .await?;
    sqlx::query("INSERT INTO asb_ops(id,attempt,project,session,env,key,signature,request,labels,trace,state,deadline,background,required_evidence) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now()+$12*interval '1 millisecond',$13,$14)")
        .bind(&id).bind(&attempt).bind(p).bind(&req.session_id).bind(&env).bind(k).bind(sig).bind(json!(req)).bind(labels).bind(trace).bind(if busy{"waiting"}else{"provisioning"})
        .bind(req.wait_timeout_ms.unwrap_or(30000) as f64).bind(req.call.background).bind(json!(required)).execute(&mut *tx).await?;
    for output in &req.outputs {
        sqlx::query("INSERT INTO asb_files(id,op,path,required) VALUES ($1,$2,$3,$4)")
            .bind(new_id())
            .bind(&id)
            .bind(&output.path)
            .bind(output.required)
            .execute(&mut *tx)
            .await?;
    }
    let sdk = h
        .get("x-agentsandbox-sdk")
        .and_then(|v| v.to_str().ok())
        .filter(|v| matches!(*v, "Python" | "Go" | "Rust" | "Node.js" | "Console"));
    let credential = asb_protocol::digest(token(h)?);
    let credential = (credential != a.admin_hash).then_some(credential);
    let gaps: Vec<Value> = [
        ("workspace_diff", "workspace"),
        ("egress_destination", "egress"),
    ]
    .into_iter()
    .filter(|(k, _)| !has(&report, k))
    .map(|(_, s)| json!({"source":s,"reason":if s=="egress"&&has(&report,"egress_sample"){"sampledOnly"}else{"unavailable"}}))
    .collect();
    sqlx::query("UPDATE asb_ops SET credential_digest=$2,capture_gaps=$3,sdk=$4 WHERE id=$1")
        .bind(&id)
        .bind(credential)
        .bind(json!(gaps))
        .bind(sdk)
        .execute(&mut *tx)
        .await?;
    for source in ["manager", "executor", "workspace", "egress"] {
        if (source == "workspace" && !has(&report, "workspace_diff"))
            || (source == "egress" && !has(&report, "egress_destination"))
        {
            continue;
        }
        sqlx::query("INSERT INTO asb_streams(op,source) VALUES($1,$2)")
            .bind(&id)
            .bind(source)
            .execute(&mut *tx)
            .await?;
    }
    if !busy {
        task(
            &mut tx,
            &format!("run/{id}"),
            &env,
            Some(&id),
            &manager,
            "run",
            json!({}),
        )
        .await?;
    }
    tx.commit().await?;
    read(a, p, &id).await
}
pub async fn record(a: &App, p: &str, id: &str) -> Api<(Value, Value)> {
    let row=sqlx::query("SELECT to_jsonb(o)-'credential_digest' op,to_jsonb(e) env FROM asb_visible_ops o JOIN asb_env e ON e.id=o.env WHERE o.project=$1 AND o.id=$2").bind(p).bind(id).fetch_one(&a.db).await?;
    Ok((row.get("op"), row.get("env")))
}
pub fn output_report(rows: &[Value]) -> Value {
    let settled = rows
        .iter()
        .all(|r| !matches!(r["status"].as_str(), Some("pending" | "staged")));
    let failed = |r: &Value| matches!(r["status"].as_str(), Some("failed" | "missing"));
    let state = if rows.is_empty() {
        "none"
    } else if rows.iter().any(|r| r["required"] == true && failed(r)) {
        "failed"
    } else if !settled {
        "pending"
    } else if rows.iter().any(failed) {
        "partial"
    } else {
        "ready"
    };
    json!({"state":state,"settled":settled,"files":rows.iter().map(|r|json!({"path":r["path"],"required":r["required"],"status":r["status"],"size":r["size_bytes"],"sha256":r["sha256"],"reason":r["reason_code"]})).collect::<Vec<_>>()})
}
pub async fn files(a: &App, p: &str, id: &str) -> Api<Vec<Value>> {
    Ok(sqlx::query_scalar("SELECT jsonb_build_object('output_id',f.id,'operation_id',f.op,'path',f.path,'required',f.required,'status',f.state,'size_bytes',f.size,'sha256',f.sha,'reason_code',f.reason,'staged_at',f.staged,'ready_at',f.ready) FROM asb_files f JOIN asb_ops o ON o.id=f.op WHERE o.project=$1 AND f.op=$2 ORDER BY array_position(ARRAY(SELECT item->>'path' FROM jsonb_array_elements(o.request->'outputs') item),f.path)")
       .bind(p).bind(id).fetch_all(&a.db).await?)
}
pub async fn read(a: &App, p: &str, id: &str) -> Api<Value> {
    let (o, e) = record(a, p, id).await?;
    let s = o["state"].as_str().unwrap_or("unknown");
    let call = &o["request"]["call"];
    let call_labels = call
        .get("labels")
        .filter(|v| v.is_array())
        .cloned()
        .unwrap_or(json!([]));
    let session_labels = o
        .get("labels")
        .filter(|v| v.is_array())
        .cloned()
        .unwrap_or(json!([]));
    let op_name = match call["type"].as_str() {
        Some("exec") => call["argv"]
            .as_array()
            .map(|l| {
                l.iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join(" ")
            })
            .or_else(|| call["command"].as_str().map(str::to_owned))
            .unwrap_or_else(|| "exec".into()),
        Some(k) if k.starts_with("files.") => {
            format!("{} {}", k, call["path"].as_str().unwrap_or(""))
        }
        Some("terminal.open") => "terminal.open".into(),
        Some("shell.run") => format!("shell.run {}", call["command"].as_str().unwrap_or("")),
        Some("http.request") => format!(
            "HTTP {} :{}{}",
            call["http"]["method"].as_str().unwrap_or("GET"),
            call["http"]["port"],
            call["http"]["path"]
                .as_str()
                .unwrap_or("/")
                .split('?')
                .next()
                .unwrap_or("/")
        ),
        _ => "exec".into(),
    };
    if matches!(s, "waiting" | "queue_cancelled" | "timedOut" | "blocked") {
        return Ok(
            json!({"operation_id":id,"idempotency_key":o["key"],"project_id":p,"session_id":o["session"],"sandbox_id":o["env"],"state":if s=="queue_cancelled"{"cancelled"}else{s},
            "enqueued_at":o["created"],"wait_deadline":o["deadline"],"finished_at":o["terminal_at"],"blocked_by_operation_id":null,"sdk":o["sdk"],"operation_name":op_name,"session_labels":session_labels,"labels":call_labels,
            "required_evidence_at_acceptance":o["required_evidence"],"network_at_acceptance":e["spec"]["network"]}),
        );
    }
    let result = &o["result"];
    let projection = crate::history::projection(a, id, result).await?;
    let release = if e["one_shot"] == true {
        if e["state"] == "terminated" {
            if origin(&e["spec"]) == "attached" {
                "detached"
            } else {
                "released"
            }
        } else if e["state"] == "draining" {
            "pending"
        } else {
            "held"
        }
    } else {
        "retained"
    };
    let state = if s == "error" { "failed" } else { s };
    let duration = match (o["started"].as_str(), o["ended"].as_str()) {
        (Some(x), Some(y)) => chrono::DateTime::parse_from_rfc3339(x)
            .ok()
            .zip(chrono::DateTime::parse_from_rfc3339(y).ok())
            .map(|(x, y)| (y - x).num_milliseconds().max(0)),
        _ => None,
    };
    let mut value = json!({"operation_id":id,"attempt_id":o["attempt"],"project_id":p,"session_id":o["session"],"sandbox_id":o["env"],"idempotency_key":o["key"],"trace":o["trace"],
      "placement":{"state":if e["native"].is_null(){"unconfirmed"}else if e["ready_at"].is_null(){"guestPending"}else{"ready"},"manager_id":e["manager"],"manager_revision":e["revision"],"origin":origin(&e["spec"]),"node_id":e["node"],"backend_instance_id":e["native"],"backend_command_id":o["native"],"object_created_at":e["object_created_at"],"ready_at":e["ready_at"],"recovered_at":null},
      "execution":{"state":state,"cancel":o["cancel"],"exit_code":result["exit_code"],"ended_at":o["ended"],"confirmed_at":o["terminal_at"],"receipt_source":result["source"].as_str().unwrap_or(if o["terminal_at"].is_null(){"none"}else{"executor"}),"started_at":o["started"],"duration_ms":duration,"remote_exit_confirmed":result["remote_exit_confirmed"].as_bool().unwrap_or(false),"remote_exit_code":if result["remote_exit_confirmed"]==true{result["exit_code"].clone()}else{Value::Null},"command_id":o["native"]},
      "release":{"state":release,"requested_at":e["release_request"],"confirmed_at":e["released"]},"evidence":projection,"sdk":o["sdk"],"operation_name":op_name,"session_labels":o["labels"],"labels":call["labels"],"accepted_at":o["created"],"sandbox_metadata":o["sandbox_metadata"],"concurrent_command_ids":o["concurrent_ops"]});
    if !result["ssh_recovery"].is_null() {
        let mut ssh = result["ssh_recovery"].clone();
        if let Some(late) = result.get("late_receipt") {
            ssh["late_receipt"] = json!({"channel_id":late["ssh_channel_id"],"exit_code":late["exit_code"],"observed_at":late["occurred_at"]});
        }
        value["execution"]["ssh_recovery"] = ssh;
    }
    if result["source"] == "policy" {
        value["execution"]["termination_reason"] = json!("ssh_retries_exhausted");
    }
    Ok(value)
}

pub async fn get(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
) -> Api<Json<Value>> {
    scope(&a, &h, &p).await?;
    let mut value = read(&a, &p, &id).await?;
    value["timings"] = crate::timings::read(&a, &p, &id, &value["evidence"]).await?;
    Ok(data(value))
}
pub async fn result(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
) -> Api<(StatusCode, Json<Value>)> {
    scope(&a, &h, &p).await?;
    let (o, _) = record(&a, &p, &id).await?;
    let r = &o["result"];
    let bg = o["background"] == true;
    if o["state"] == "error" {
        return Err(Problem::new(
            422,
            "ExecutorError",
            r["message"].as_str().unwrap_or("Executor failed"),
            "执行器无法完成请求",
        ));
    }
    if ["queue_cancelled", "blocked", "timedOut"]
        .iter()
        .any(|s| o["state"] == *s)
        || (o["state"] == "unknown" && r["ssh_recovery"].is_null())
    {
        return Err(Problem::new(
            409,
            "OutcomeUnavailable",
            "Operation has no confirmed command result",
            "未取得已确认的命令结果",
        ));
    }
    if (bg && o["native"].is_null()) || (!bg && o["terminal_at"].is_null()) {
        return Ok((
            StatusCode::ACCEPTED,
            data(json!({"operation_id":id,"sandbox_id":o["env"],"id":o["native"]})),
        ));
    }
    let files = files(&a, &p, &id).await?;
    let policy = r["source"] == "policy";
    let err = if !bg && o["state"] == "failed" {
        json!({"code":if policy{"ssh_retries_exhausted"}else{"CommandExecError"},
        "message":if policy{"Platform exit 1 after five SSH checks; remote exit unknown / SSH 五轮超时，远端退出未知"}else{"Command exited nonzero / 命令非零退出"},"source":if policy{"policy"}else if r["source"]=="ssh"{"ssh_receipt"}else{"executor"},"remote_exit_confirmed":!policy,"remote_exit_code":if policy{Value::Null}else{r["exit_code"].clone()}})
    } else {
        Value::Null
    };
    let lines = |v: &Value| {
        if bg || v.as_str().unwrap_or("").is_empty() {
            json!([])
        } else {
            json!([{"text":v}])
        }
    };
    let mut output = json!({"id":o["native"],"operation_id":id,"sandbox_id":o["env"],"background":bg,"exit_code":if bg{Value::Null}else{r["exit_code"].clone()},"finished_at":if bg{Value::Null}else{o["ended"].clone()},"started_at":o["started"],"logs":{"stdout":lines(&r["stdout"]),"stderr":lines(&r["stderr"])},"error":err,"outputs":output_report(&files)});
    if let Some(file) = r.get("file") {
        output["file"] = file.clone();
    }
    if let Some(http) = r.get("http") {
        output["http"] = http.clone();
    }
    Ok((StatusCode::OK, data(output)))
}
pub async fn list(
    State(a): State<App>,
    Path(p): Path<String>,
    h: HeaderMap,
    Query(q): Query<BTreeMap<String, String>>,
) -> Api<Json<Value>> {
    scope(&a, &h, &p).await?;
    let (ids, next) = crate::pages::ops(&a, &p, &q).await?;
    let mut out = vec![];
    for id in ids {
        out.push(read(&a, &p, &id).await?);
    }
    Ok(data(json!({"items":out,"next_cursor":next})))
}
pub async fn cancel_op(a: &App, p: &str, id: &str) -> Api<Value> {
    let mut tx = transaction(a).await?;
    let row=sqlx::query("SELECT o.state,o.env,e.manager,e.spec FROM asb_ops o JOIN asb_env e ON e.id=o.env WHERE o.id=$1 AND o.project=$2").bind(id).bind(p).fetch_one(&mut *tx).await?;
    match row.get::<String, _>("state").as_str() {
        "waiting" => {
            crate::queue::finish(&mut tx, id, "queue_cancelled", "queue_cancelled").await?;
        }
        "running" | "provisioning" | "unknown" => {
            sqlx::query("UPDATE asb_ops SET cancel='requested',stop_reason='operator' WHERE id=$1")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            task(
                &mut tx,
                &format!("stop/{id}"),
                row.get("env"),
                Some(id),
                row.get("manager"),
                "stop",
                json!({}),
            )
            .await?;
        }
        _ => {}
    }
    tx.commit().await?;
    read(a, p, id).await
}
pub async fn cancel(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
) -> Api<Json<Value>> {
    scope(&a, &h, &p).await?;
    Ok(data(cancel_op(&a, &p, &id).await?))
}
pub async fn outputs(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
) -> Api<Json<Value>> {
    scope(&a, &h, &p).await?;
    record(&a, &p, &id).await?;
    let items = files(&a, &p, &id).await?;
    Ok(data(
        json!({"operation_id":id,"project_id":p,"status":output_report(&items)["state"],"items":items}),
    ))
}
pub async fn download(
    State(a): State<App>,
    Path((p, id, f)): Path<(String, String, String)>,
    h: HeaderMap,
) -> Api<Response> {
    scope(&a, &h, &p).await?;
    record(&a, &p, &id).await?;
    let row=sqlx::query("SELECT f.sha,f.state FROM asb_files f JOIN asb_ops o ON o.id=f.op WHERE o.project=$1 AND o.id=$2 AND f.id=$3").bind(&p).bind(&id).bind(&f).fetch_one(&a.db).await?;
    if row.get::<String, _>("state") != "ready" {
        return Err(Problem::conflict());
    }
    let bytes = a
        .objects
        .get(&format!("outputs/{p}/{id}/{f}"))
        .await
        .map_err(|_| {
            Problem::new(
                503,
                "ObjectUnavailable",
                "File storage unavailable",
                "文件存储暂不可用",
            )
        })?;
    if asb_protocol::digest(&bytes) != row.get::<String, _>("sha") {
        return Err(Problem::new(
            409,
            "IntegrityError",
            "File integrity mismatch",
            "文件摘要不匹配",
        ));
    }
    Ok(([(header::CONTENT_TYPE, "application/octet-stream")], bytes).into_response())
}
