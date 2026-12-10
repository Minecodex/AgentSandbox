use crate::{base::*, environments::drain};
use asb_protocol::{Dispatch, now};
use axum::{
    Extension, Json,
    body::Bytes,
    extract::{Path, State},
};
use serde_json::{Value, json};
use sqlx::Row;
#[derive(Clone)]
pub struct Identity(pub String);
async fn verify(tx: &mut Tx<'_>, id: &str, identity: &Identity) -> Api<i64> {
    Ok(
        sqlx::query_scalar("SELECT revision FROM asb_managers WHERE id=$1 AND fingerprint=$2")
            .bind(id)
            .bind(&identity.0)
            .fetch_one(&mut **tx)
            .await?,
    )
}
pub async fn poll(
    State(a): State<App>,
    Path(manager): Path<String>,
    Extension(identity): Extension<Identity>,
    Json(report): Json<Value>,
) -> Api<Json<Value>> {
    let mut tx = transaction(&a).await?;
    let revision = verify(&mut tx, &manager, &identity).await?;
    if report["manager_revision"].as_i64() != Some(revision) {
        let config:Value=sqlx::query_scalar("SELECT jsonb_build_object('kind',kind,'revision',revision,'settings',config) FROM asb_managers WHERE id=$1").bind(&manager).fetch_one(&mut *tx).await?;
        return Ok(data(json!({"task":null,"configuration":config})));
    }
    let delivery = report["lane"] == "delivery";
    if !delivery {
        if !report["runtimes"].is_array() || !report["capacity"].is_object() {
            return Err(Problem::bad());
        }
        sqlx::query("UPDATE asb_managers SET heartbeat=now(),report=$2 WHERE id=$1")
            .bind(&manager)
            .bind(&report)
            .execute(&mut *tx)
            .await?;
        crate::metrics::sample(&mut tx, &manager, &report).await?;
    }
    let mut row = None;
    for _ in 0..100 {
        let candidate = sqlx::query(
            "SELECT t.*, e.project, e.spec, e.native, e.revision, e.state AS env_state,
                    o.attempt, o.request, o.cancel, o.sandbox_metadata AS execution_metadata,
                    o.native AS command_id, o.state AS op_state
               FROM asb_tasks t JOIN asb_env e ON e.id=t.env LEFT JOIN asb_ops o ON o.id=t.op
              WHERE t.manager=$1
                AND (e.revision=$2 OR (e.state='terminated' AND t.kind IN ('upload','purge','metrics')))
                AND ((t.kind IN ('upload','purge','metrics'))=$3)
                AND NOT t.done AND t.due<=now() AND (t.leased_until IS NULL OR t.leased_until<now())
                AND (t.kind NOT IN ('run','stop','shell_open','shell_close','snapshot','pause','resume') OR e.native IS NOT NULL)
                -- Allocated object and ready guest are separate receipts.
                AND NOT (t.kind='run' AND t.generation=0 AND e.state='provisioning')
                AND (t.kind<>'release' OR NOT EXISTS (
                    SELECT 1 FROM asb_tasks l WHERE l.env=e.id AND NOT l.done
                    AND l.kind IN ('snapshot','pause','resume','shell_open','shell_close')))
              ORDER BY CASE t.kind WHEN 'create' THEN 0 WHEN 'stop' THEN 1 WHEN 'release' THEN 2 ELSE 3 END,t.due,t.id
              LIMIT 1 FOR UPDATE OF t SKIP LOCKED")
            .bind(&manager).bind(revision).bind(delivery).fetch_optional(&mut *tx).await?;
        let Some(candidate) = candidate else {
            break;
        };
        if crate::dispatch_guard::before_lease(&mut tx, &candidate).await? {
            row = Some(candidate);
            break;
        }
    }
    let Some(r) = row else {
        tx.commit().await?;
        return Ok(data(json!({"task":null})));
    };
    let id: String = r.get("id");
    let generation: i64 = r.get::<i64, _>("generation") + 1;
    if generation == 1 && r.get::<String, _>("kind") == "run" {
        sqlx::query(
            "UPDATE asb_ops SET sandbox_metadata=coalesce($2->'metadata','{}'::jsonb) WHERE id=$1",
        )
        .bind(r.get::<Option<String>, _>("op"))
        .bind(r.get::<Value, _>("spec"))
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query(
        "UPDATE asb_tasks SET generation=$2,leased_until=now()+interval '90 seconds',first_claimed_at=coalesce(first_claimed_at,now()) WHERE id=$1",
    )
    .bind(&id)
    .bind(generation)
    .execute(&mut *tx)
    .await?;
    let mut payload: Value = r.get("payload");
    payload["env_state"] = json!(r.get::<String, _>("env_state"));
    for (field, col) in [("request", "request")] {
        if let Some(v) = r.get::<Option<Value>, _>(col) {
            payload[field] = v;
        }
    }
    for (field, col) in [
        ("cancel", "cancel"),
        ("command_id", "command_id"),
        ("op_state", "op_state"),
    ] {
        if let Some(v) = r.get::<Option<String>, _>(col) {
            payload[field] = json!(v);
        }
    }
    if let Some(op) = r.get::<Option<String>, _>("op") {
        let log_offset:i64=sqlx::query_scalar("SELECT coalesce(max(offset_bytes+length(data)),0)::bigint FROM asb_log_chunks WHERE op=$1").bind(&op).fetch_one(&mut *tx).await?;
        payload["log_offset"] = json!(log_offset);
        let f:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',id,'path',path,'status',state,'sha256',sha) FROM asb_files WHERE op=$1 ORDER BY path").bind(op).fetch_all(&mut *tx).await?;
        payload["files"] = json!(f);
    }
    let mut spec: Value = r.get("spec");
    if generation > 1 && r.get::<String, _>("kind") == "run" {
        spec["metadata"] = r.get::<Value, _>("execution_metadata");
    }
    if r.get::<String, _>("kind") == "create" {
        let src = &spec["workspace_source"];
        if let Some(sid) = src["source_id"].as_str() {
            let manifest: Value =
                sqlx::query_scalar("SELECT manifest FROM asb_sources WHERE project=$1 AND id=$2")
                    .bind(r.get::<String, _>("project"))
                    .bind(sid)
                    .fetch_one(&mut *tx)
                    .await?;
            payload["source"] = manifest;
        }
    }
    let task = Dispatch {
        task_id: id,
        generation,
        kind: r.get("kind"),
        project: r.get("project"),
        sandbox: r.get("env"),
        manager,
        revision: r.get("revision"),
        native: r.get("native"),
        spec,
        operation: r.get("op"),
        attempt: r.get("attempt"),
        payload,
    };
    tx.commit().await?;
    Ok(data(json!({"task":task})))
}
pub async fn ack(
    State(a): State<App>,
    Path((manager, id)): Path<(String, String)>,
    Extension(identity): Extension<Identity>,
    Json(payload): Json<Value>,
) -> Api<Json<Value>> {
    let mut tx = transaction(&a).await?;
    let rev = verify(&mut tx, &manager, &identity).await?;
    let row=sqlx::query("SELECT t.*,e.native,e.project,e.spec,e.revision,e.one_shot,e.state AS env_state,o.session,o.attempt,o.state AS op_state,o.native AS command_id FROM asb_tasks t JOIN asb_env e ON e.id=t.env LEFT JOIN asb_ops o ON o.id=t.op WHERE t.id=$1 AND t.manager=$2 FOR UPDATE OF t")
        .bind(&id).bind(&manager).fetch_one(&mut *tx).await?;
    if row.get::<i64, _>("generation") != payload["generation"].as_i64().unwrap_or(-1)
        || (row.get::<i64, _>("revision") != rev
            && !(row.get::<String, _>("env_state") == "terminated"
                && matches!(
                    row.get::<String, _>("kind").as_str(),
                    "upload" | "purge" | "metrics"
                )))
    {
        return Err(Problem::conflict());
    }
    if row.get::<bool, _>("done") {
        return Ok(data(json!({"ack":true})));
    }
    let env: String = row.get("env");
    let p: String = row.get("project");
    let op: Option<String> = row.get("op");
    let kind: String = row.get("kind");
    if kind == "create" && row.get::<String, _>("env_state") == "terminated" {
        // Older deployments may still have a leased probe for an already released object.
        sqlx::query("UPDATE asb_tasks SET done=true,leased_until=NULL WHERE id=$1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Ok(data(json!({"ack":true})));
    }
    let spec: Value = row.get("spec");
    let response = &payload["result"];
    let state = response["state"].as_str().unwrap_or("unknown");
    if kind != "create" && state != "retry" {
        let original = row.get::<Option<String>, _>("native");
        if original.is_none() || response["native"] != json!(original) {
            return Err(Problem::conflict());
        }
    }
    if kind == "create"
        && matches!(state, "allocated" | "ready" | "init_failed")
        && row
            .get::<Option<String>, _>("native")
            .is_some_and(|id| response["native"] != id)
    {
        return Err(Problem::conflict());
    }
    if response["source"] == "policy"
        && (spec["runtime"] != "ssh"
            || response["ssh_channel_id"] != json!(row.get::<Option<String>, _>("attempt"))
            || response["ssh_recovery"]["attempts"]
                .as_array()
                .is_none_or(|l| l.len() != 5 || l.iter().any(|r| r["result"] != "timed_out")))
    {
        return Err(Problem::conflict());
    }
    let mut done = false;
    let mut delay = 0.35;
    if kind == "metrics" && state != "retry" {
        if state == "sample" {
            let v = &response["sample"];
            sqlx::query("INSERT INTO asb_instance_samples(env,sampled_at,metrics) VALUES($1,$2::text::timestamptz,$3) ON CONFLICT DO NOTHING").bind(&env).bind(str_at(v,"sampled_at")?).bind(v).execute(&mut *tx).await?;
        }
        done = row.get::<String, _>("env_state") == "terminated";
        delay = 15.;
    } else if kind == "release" && row.get::<String, _>("env_state") == "terminated" {
        done = true;
    } else if kind == "purge" && state == "purged" {
        done = true;
    } else if state == "retry" {
        delay = 2.;
    } else if kind == "create" {
        if let Some(init) = response.get("initialization") {
            sqlx::query("UPDATE asb_sessions SET touched=now() WHERE project=$2 AND id=(SELECT create_session FROM asb_env WHERE id=$1 AND initialization<>$3)").bind(&env).bind(&p).bind(init).execute(&mut *tx).await?;
            sqlx::query("UPDATE asb_env SET initialization=$2 WHERE id=$1")
                .bind(&env)
                .bind(init)
                .execute(&mut *tx)
                .await?;
        }
        if state == "init_failed" {
            sqlx::query("UPDATE asb_env SET native=$2,node=$3,release_info=$4 WHERE id=$1")
                .bind(&env)
                .bind(str_at(response, "native")?)
                .bind(response["node"].as_str())
                .bind(json!({"initialization_failed":true,"reason":"initialization_failed"}))
                .execute(&mut *tx)
                .await?;
            sqlx::query("UPDATE asb_ops SET state='error',terminal_at=now(),result=$2 WHERE env=$1 AND state='provisioning'").bind(&env).bind(json!({"code":"InitializationFailed","message":{"en":"Workspace initialization failed","zh":"工作区初始化失败"}})).execute(&mut *tx).await?;
            sqlx::query("UPDATE asb_files f SET state='failed',reason='initialization_failed' FROM asb_ops o WHERE o.env=$1 AND o.id=f.op AND f.state='pending'").bind(&env).execute(&mut *tx).await?;
            sqlx::query(
                "UPDATE asb_tasks SET done=true WHERE env=$1 AND kind='run' AND generation=0",
            )
            .bind(&env)
            .execute(&mut *tx)
            .await?;
            drain(&mut tx, &p, &env, true).await?;
            done = true;
        } else if state == "allocated" {
            let native = str_at(response, "native")?;
            let changed=sqlx::query("UPDATE asb_env SET native=$2,node=$3,object_created_at=coalesce(object_created_at,$4::text::timestamptz),object_confirmed_at=coalesce(object_confirmed_at,now()) WHERE id=$1 AND (native IS NULL OR native=$2)").bind(&env).bind(native).bind(response["node"].as_str()).bind(response["object_created_at"].as_str()).execute(&mut *tx).await?.rows_affected();
            if changed == 0 {
                return Err(Problem::conflict());
            }
            done = row.get::<String, _>("env_state") == "draining";
            delay = 1.;
        } else if state == "absent" && row.get::<String, _>("env_state") == "draining" {
            sqlx::query("UPDATE asb_env SET state='terminated',released=now(),release_info=release_info||jsonb_build_object('state','confirmed','confirmed_at',now(),'reason',NULL,'pending_operations','[]'::jsonb,'command_stop_confirmed',true) WHERE id=$1 AND native IS NULL").bind(&env).execute(&mut *tx).await?;
            done = true;
        } else if state == "ready" {
            let native = str_at(response, "native")?;
            let node = str_at(response, "node")?;
            sqlx::query("UPDATE asb_env SET native=$2,node=$3,object_created_at=coalesce(object_created_at,$4::text::timestamptz),ready_at=coalesce(ready_at,$5::text::timestamptz),object_confirmed_at=coalesce(object_confirmed_at,now()),ready_confirmed_at=coalesce(ready_confirmed_at,now()),state=CASE WHEN state='draining' THEN state ELSE 'running' END WHERE id=$1 AND (native IS NULL OR native=$2)").bind(&env).bind(native).bind(node).bind(response["object_created_at"].as_str()).bind(response["ready_at"].as_str()).execute(&mut *tx).await?;
            task(
                &mut tx,
                &format!("metrics/{env}"),
                &env,
                None,
                &manager,
                "metrics",
                json!({}),
            )
            .await?;
            done = true;
        } else if state == "rejected" {
            sqlx::query("UPDATE asb_env SET state='failed',release_info=$2 WHERE id=$1")
                .bind(&env)
                .bind(response)
                .execute(&mut *tx)
                .await?;
            sqlx::query("UPDATE asb_ops SET state='error',terminal_at=now(),result=$2 WHERE env=$1 AND state='provisioning'").bind(&env).bind(response).execute(&mut *tx).await?;
            sqlx::query("UPDATE asb_files f SET state='failed',reason='not_started' FROM asb_ops o WHERE o.env=$1 AND o.id=f.op AND f.state='pending'").bind(&env).execute(&mut *tx).await?;
            sqlx::query(
                "UPDATE asb_tasks SET done=true WHERE env=$1 AND kind='run' AND generation=0",
            )
            .bind(&env)
            .execute(&mut *tx)
            .await?;
            if row.get::<bool, _>("one_shot") {
                drain(&mut tx, &p, &env, false).await?;
            }
            done = true;
        }
    } else if kind == "release" && matches!(state, "deleted" | "detached") {
        let expected = if spec["mode"] == "attach" {
            "detached"
        } else {
            "deleted"
        };
        if expected != state {
            return Err(Problem::conflict());
        }
        let stopped:bool=sqlx::query_scalar("SELECT NOT EXISTS(SELECT 1 FROM asb_ops WHERE env=$1 AND (state IN ('running','unknown','provisioning') OR result->>'source'='policy'))").bind(&env).fetch_one(&mut *tx).await?;
        let receipt = json!({"state":"confirmed","confirmed_at":now(),"pending_operations":[],"reason":null,"command_stop_confirmed":stopped});
        sqlx::query("UPDATE asb_env SET state='terminated',released=now(),release_info=release_info||$2 WHERE id=$1").bind(&env).bind(receipt).execute(&mut *tx).await?;
        sqlx::query("UPDATE asb_env SET initialization=jsonb_set(initialization,'{state}','\"cancelled\"') WHERE id=$1 AND initialization->>'state' IN('running','starting')").bind(&env).execute(&mut *tx).await?;
        sqlx::query("UPDATE asb_sessions SET touched=now() WHERE project=$2 AND id=(SELECT create_session FROM asb_env WHERE id=$1)").bind(&env).bind(&p).execute(&mut *tx).await?;
        // The release receipt settles any remaining allocation probe for this exact backend.
        sqlx::query("UPDATE asb_tasks SET done=true,leased_until=NULL WHERE env=$1 AND kind='create' AND NOT done")
            .bind(&env).execute(&mut *tx).await?;
        sqlx::query("UPDATE asb_shells SET state='closed',closed=now(),cwd='' WHERE env=$1 AND state<>'closed'").bind(&env).execute(&mut *tx).await?;
        done = true;
    } else if kind.starts_with("shell_") {
        let q: Value = row.get("payload");
        if let Some(confirmed) = crate::lifecycle::shell_completion(&kind, state) {
            sqlx::query("UPDATE asb_shells SET state=CASE WHEN $2='open' AND state IN ('closing','closed') THEN state ELSE $2 END,cwd=CASE WHEN $2='closed' OR state='closed' THEN '' ELSE coalesce($3,cwd) END,closed=CASE WHEN $2='closed' THEN coalesce(closed,now()) ELSE closed END WHERE id=$1 AND env=$4")
            .bind(&q["id"].as_str()).bind(confirmed).bind(response["cwd"].as_str()).bind(&env).execute(&mut *tx).await?;
            done = true;
        }
    } else if kind == "snapshot" && state == "rejected" {
        sqlx::query("UPDATE asb_env SET state='running' WHERE id=$1 AND state='updating' AND release_request IS NULL").bind(&env).execute(&mut *tx).await?;
        done = true;
    } else if kind == "pause" || kind == "resume" {
        if matches!(state, "paused" | "running") {
            sqlx::query("UPDATE asb_env SET state=$2 WHERE id=$1 AND release_request IS NULL")
                .bind(&env)
                .bind(state)
                .execute(&mut *tx)
                .await?;
            done = true;
        }
    } else if let Some(op) = op.as_deref() {
        if kind == "upload" && state == "uploaded" {
            let missing: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM asb_files WHERE op=$1 AND state='staged')",
            )
            .bind(op)
            .fetch_one(&mut *tx)
            .await?;
            done = !missing;
        }
        if kind == "run" || kind == "stop" {
            crate::logs::append(&mut tx, op, response).await?;
            let old: String = row.get("op_state");
            let original: Option<String> = row.get("command_id");
            let received = response["id"].as_str();
            if original.is_some() && received.is_some() && original.as_deref() != received {
                return Err(Problem::conflict());
            }
            if received.is_some() && response["started_at"].is_string() && old != "unknown" {
                sqlx::query("UPDATE asb_ops SET native=coalesce(native,$2) WHERE id=$1")
                    .bind(op)
                    .bind(received)
                    .execute(&mut *tx)
                    .await?;
                sqlx::query("UPDATE asb_ops o SET concurrent_ops=(SELECT coalesce(jsonb_agg(DISTINCT ids.id),'[]') FROM (SELECT jsonb_array_elements_text(o.concurrent_ops) AS id UNION SELECT t.native FROM asb_ops t JOIN asb_env e ON e.id=t.env WHERE t.id<>o.id AND t.project=o.project AND e.spec->>'workspace_key'=$2 AND (t.state='running' OR t.id=$3) AND t.native IS NOT NULL) ids) FROM asb_env b WHERE b.id=o.env AND b.spec->>'workspace_key'=$2 AND o.project=$1 AND (o.state='running' OR o.id=$3)").bind(&p).bind(spec["workspace_key"].as_str()).bind(op).execute(&mut *tx).await?;
            }
            if !matches!(old.as_str(), "running" | "unknown" | "provisioning") {
                done = true;
            } else if state == "starting" {
                delay = 0.15;
            } else if state == "running" || state == "unknown" {
                sqlx::query("UPDATE asb_ops SET state=$2,native=coalesce(native,$3),started=coalesce(started,$4::text::timestamptz),result=$5 WHERE id=$1")
                    .bind(op).bind(state).bind(received).bind(response["started_at"].as_str()).bind(response).execute(&mut *tx).await?;
                if old == "provisioning" && state == "running" {
                    event(&mut tx,op,"executor",1,json!({"kind":"command","summary":"Started / 已启动","occurred_at":response["started_at"]})).await?;
                }
                delay = if state == "unknown" { 2. } else { 0.35 };
            } else if matches!(state, "succeeded" | "failed" | "cancelled" | "error") {
                // An unconfirmed transport outcome is never a successful terminal receipt.
                if matches!(state, "succeeded" | "failed")
                    && response["source"] != "policy"
                    && response["remote_exit_confirmed"] != true
                {
                    return Err(Problem::conflict());
                }
                let session: String = row.get("session");
                touch(&mut tx, &p, &session, None).await?;
                sqlx::query("UPDATE asb_ops SET state=$2,native=coalesce(native,$3),result=$4,terminal_at=now(),started=coalesce(started,$5::text::timestamptz),ended=$6::text::timestamptz,cancel=CASE WHEN $2='cancelled' THEN 'confirmed' ELSE cancel END WHERE id=$1")
                    .bind(op).bind(state).bind(received).bind(response).bind(response["started_at"].as_str()).bind(response["finished_at"].as_str()).execute(&mut *tx).await?;
                let started:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM asb_outbox WHERE op=$1 AND source='executor' AND seq=1)").bind(op).fetch_one(&mut *tx).await?;
                if !started {
                    event(&mut tx,op,"executor",1,json!({"kind":"command","summary":"Command receipt / 命令回执","occurred_at":response["started_at"]})).await?;
                }
                event(&mut tx,op,"executor",2,json!({"kind":"output","summary":response["stdout"],"stderr":response["stderr"],"occurred_at":response["finished_at"]})).await?;
                event(&mut tx,op,"executor",3,json!({"kind":if response["source"]=="policy"{"policy"}else{"exit"},"summary":state,"exit_code":response["exit_code"],"occurred_at":response["finished_at"]})).await?;
                let changes = response["changes"].as_array();
                if let Some(changes) = changes {
                    for (i, change) in changes.iter().enumerate() {
                        let mut change = change.clone();
                        change["occurred_at"] = response["finished_at"].clone();
                        change["capture_method"] = json!(if response["file"].is_object() {
                            "file_api"
                        } else {
                            "workspace_snapshot"
                        });
                        let sealed = crate::evidence::material(&mut tx, op, change).await?;
                        event(&mut tx, op, "workspace", i as i64 + 1, sealed).await?;
                    }
                }
                event(&mut tx,op,"manager",1,json!({"kind":"placement","summary":row.get::<Option<String>,_>("native"),"occurred_at":response["started_at"]})).await?;
                crate::evidence::seal(&mut tx, op, "manager", 1).await?;
                let mut executor_tail = 3;
                if let Some(http) = response.get("http") {
                    event(&mut tx,op,"executor",4,json!({"kind":"service","summary":format!("{} :{}{} → {}",http["method"].as_str().unwrap_or("HTTP"),http["port"],http["path"].as_str().unwrap_or("/"),http["status"]),"port":http["port"],"method":http["method"],"path":http["path"],"status":http["status"],"size_bytes":http["size_bytes"],"occurred_at":response["finished_at"]})).await?;
                    executor_tail = 4;
                }
                crate::evidence::seal(&mut tx, op, "executor", executor_tail).await?;
                if changes.is_some() {
                    crate::evidence::seal(
                        &mut tx,
                        op,
                        "workspace",
                        changes.map_or(0, |x| x.len()) as i64,
                    )
                    .await?;
                }
                if let Some(destinations) = response["network_destinations"].as_array() {
                    for (i, v) in destinations.iter().enumerate() {
                        event(&mut tx,op,"egress",i as i64+1,json!({"kind":"network","summary":v,"observation_scope":"sampled_process_socket","occurred_at":response["finished_at"]})).await?;
                    }
                    crate::evidence::seal(&mut tx, op, "egress", destinations.len() as i64).await?;
                }
                if let Some(tail) = response["egress_final_seq"].as_i64() {
                    crate::evidence::seal(&mut tx, op, "egress", tail).await?;
                }
                let exhausted = response["source"] == "policy";
                if let Some(shell) = response["cwd"].as_str() {
                    sqlx::query("UPDATE asb_shells s SET cwd=$2 FROM asb_ops o WHERE o.id=$1 AND s.id=o.request->'call'->>'shell_session_id' AND s.env=o.env").bind(op).bind(shell).execute(&mut *tx).await?;
                }
                for f in response["outputs"].as_array().into_iter().flatten() {
                    crate::queue::reserve_file(&mut tx, &p, op, f).await?;
                }
                sqlx::query("UPDATE asb_files SET state='failed',reason='capture_unconfirmed' WHERE op=$1 AND state='pending'").bind(op).execute(&mut *tx).await?;
                let staged: bool = sqlx::query_scalar(
                    "SELECT EXISTS(SELECT 1 FROM asb_files WHERE op=$1 AND state='staged')",
                )
                .bind(op)
                .fetch_one(&mut *tx)
                .await?;
                if staged {
                    task(
                        &mut tx,
                        &format!("upload/{op}"),
                        &env,
                        Some(op),
                        &manager,
                        "upload",
                        json!({}),
                    )
                    .await?;
                }
                done = true;
                if exhausted || row.get::<bool, _>("one_shot") {
                    drain(&mut tx, &p, &env, false).await?;
                }
            }
        }
    }
    sqlx::query("UPDATE asb_tasks SET leased_until=NULL,done=$2,due=now()+$3*interval '1 second',result=$4,completed_at=CASE WHEN $2 THEN coalesce(completed_at,now()) ELSE NULL END WHERE id=$1").bind(id).bind(done).bind(delay).bind(response).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(data(json!({"ack":true})))
}
pub async fn upload(
    State(a): State<App>,
    Path((manager, op, file)): Path<(String, String, String)>,
    Extension(identity): Extension<Identity>,
    body: Bytes,
) -> Api<Json<Value>> {
    let mut tx = transaction(&a).await?;
    let rev = verify(&mut tx, &manager, &identity).await?;
    let r=sqlx::query("SELECT f.sha,f.size,f.state,o.project,o.session,p.config FROM asb_files f JOIN asb_visible_ops o ON f.op=o.id JOIN asb_env e ON e.id=o.env JOIN asb_projects p ON p.id=o.project WHERE f.id=$1 AND o.id=$2 AND e.manager=$3 AND (e.revision=$4 OR e.state='terminated')").bind(&file).bind(&op).bind(&manager).bind(rev).fetch_one(&mut *tx).await?;
    if r.get::<String, _>("state") == "ready" {
        return Ok(data(json!({"verified":true})));
    }
    if r.get::<String, _>("state") != "staged"
        || r.get::<Option<i64>, _>("size") != Some(body.len() as i64)
        || r.get::<Option<String>, _>("sha").as_deref()
            != Some(asb_protocol::digest(&body).as_str())
    {
        return Err(Problem::conflict());
    }
    let p: String = r.get("project");
    let session: String = r.get("session");
    tx.commit().await?;
    a.objects
        .put(&format!("outputs/{p}/{op}/{file}"), body.to_vec())
        .await
        .map_err(|_| {
            Problem::new(
                503,
                "UploadPending",
                "Object upload pending",
                "对象上传待重试",
            )
        })?;
    let mut tx = transaction(&a).await?;
    let exists = sqlx::query(
        "UPDATE asb_files f SET state='ready',ready=now() WHERE f.id=$1 AND f.state='staged' AND EXISTS(SELECT 1 FROM asb_visible_ops o WHERE o.id=f.op)",
    )
    .bind(&file)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if exists > 0 {
        touch(&mut tx, &p, &session, None).await?;
    } else {
        sqlx::query("INSERT INTO asb_gc_objects(key) SELECT $1 WHERE NOT EXISTS(SELECT 1 FROM asb_files WHERE id=$2) ON CONFLICT DO NOTHING").bind(format!("outputs/{p}/{op}/{file}")).bind(file).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(data(json!({"verified":true})))
}
pub async fn maintain(a: &App) -> Api<()> {
    let mut tx = transaction(a).await?;
    crate::queue::promote(&mut tx).await?;
    let rows=sqlx::query("SELECT id,project FROM asb_env WHERE state='draining' OR (expires<=now() AND state NOT IN ('terminated','failed')) LIMIT 100").fetch_all(&mut *tx).await?;
    for r in rows {
        drain(&mut tx, r.get("project"), r.get("id"), false).await?;
    }
    tx.commit().await?;
    Ok(())
}
