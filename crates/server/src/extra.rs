use crate::{base::*, dispatch::Identity, operations};
use axum::{
    Extension, Json,
    extract::{Path, State},
    http::HeaderMap,
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use sqlx::Row;
type Reply = Api<Json<Value>>;
pub async fn lifecycle(
    State(a): State<App>,
    Path((p, id, action)): Path<(String, String, String)>,
    h: HeaderMap,
    Json(opts): Json<Value>,
) -> Reply {
    scope(&a, &h, &p).await?;
    if !opts.as_object().is_some_and(|o| {
        o.keys().all(|k| {
            matches!(
                k.as_str(),
                "name" | "exclude" | "session_id" | "session_labels"
            )
        })
    }) {
        return Err(Problem::bad());
    }
    if let Some(exclude) = opts.get("exclude") {
        if !exclude.as_array().is_some_and(|a| {
            a.len() <= 32
                && a.iter().all(|v| {
                    v.as_str().is_some_and(|s| {
                        !s.is_empty() && s.len() <= 512 && !s.contains(['\0', '\\'])
                    })
                })
        }) {
            return Err(Problem::bad());
        }
    }
    if let Some(name) = opts.get("name") {
        if !name
            .as_str()
            .is_some_and(|s| !s.trim().is_empty() && s.len() <= 160)
        {
            return Err(Problem::bad());
        }
    }
    if !matches!(action.as_str(), "pause" | "resume" | "snapshot") {
        return Err(Problem::bad());
    }
    let mut tx = transaction(&a).await?;
    if let Some(sid) = opts.get("session_id") {
        let sid = ident(sid.as_str().ok_or_else(Problem::bad)?)?;
        let labels: Option<Vec<asb_protocol::Label>> = if opts["session_labels"].is_null() {
            None
        } else {
            Some(
                serde_json::from_value(opts["session_labels"].clone())
                    .map_err(|_| Problem::bad())?,
            )
        };
        if labels
            .as_ref()
            .is_some_and(|ls| !asb_protocol::labels_ok(ls))
        {
            return Err(Problem::bad());
        }
        crate::retention::prepare(&mut tx, &p, sid).await?;
        touch(&mut tx, &p, sid, labels.as_ref().map(|v| json!(v))).await?;
    }
    let r=sqlx::query("SELECT e.manager,e.spec,e.state,m.report,p.config FROM asb_env e JOIN asb_managers m ON e.manager=m.id JOIN asb_projects p ON p.id=e.project WHERE e.id=$1 AND e.project=$2 AND e.release_request IS NULL AND m.enabled AND m.heartbeat>now()-interval '30 seconds'").bind(&id).bind(&p).fetch_one(&mut *tx).await?;
    if !allowed(&r.get("config"), r.get("manager")) {
        return Err(Problem::forbidden());
    }
    if !has(
        &r.get("report"),
        if action == "resume" { "pause" } else { &action },
    ) {
        return Err(Problem::unsupported());
    }
    if !crate::lifecycle::can_start(&action, &r.get::<String, _>("state")) {
        return Err(Problem::conflict());
    }
    let busy:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM asb_ops WHERE env=$1 AND state IN ('provisioning','running','waiting','unknown'))").bind(&id).fetch_one(&mut *tx).await?;
    if busy || crate::lifecycle::pending(&mut tx, &id).await? {
        return Err(Problem::conflict());
    }
    let task_id = asb_protocol::new_id();
    sqlx::query("UPDATE asb_env SET state='updating' WHERE id=$1")
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    task(
        &mut tx,
        &task_id,
        &id,
        None,
        r.get("manager"),
        &action,
        opts,
    )
    .await?;
    tx.commit().await?;
    Ok(data(json!({"task_id":task_id,"state":"requested"})))
}
pub async fn lifecycle_task(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
) -> Reply {
    scope(&a, &h, &p).await?;
    let row=sqlx::query("SELECT t.id,t.env,t.kind,t.done,t.result,t.created,t.completed_at,e.state AS environment_state FROM asb_tasks t JOIN asb_env e ON e.id=t.env WHERE e.project=$1 AND t.id=$2 AND t.kind IN ('snapshot','pause','resume') AND NOT e.history_hidden").bind(&p).bind(&id).fetch_one(&a.db).await?;
    Ok(data(lifecycle_view(&row)))
}
fn lifecycle_view(row: &sqlx::postgres::PgRow) -> Value {
    let result: Option<Value> = row.get("result");
    json!({"task_id":row.get::<String,_>("id"),"sandbox_id":row.get::<String,_>("env"),"action":row.get::<String,_>("kind"),"state":if row.get::<bool,_>("done"){if result.is_none(){"cancelled"}else if result.as_ref().is_some_and(|r|r["state"]=="rejected"||r["state"]=="error"){"failed"}else{"succeeded"}}else{"pending"},"created_at":row.get::<chrono::DateTime<chrono::Utc>,_>("created"),"completed_at":row.get::<Option<chrono::DateTime<chrono::Utc>>,_>("completed_at"),"environment_state":row.get::<String,_>("environment_state"),"result":result})
}
pub async fn lifecycle_tasks(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::BTreeMap<String, String>>,
) -> Reply {
    scope(&a, &h, &p).await?;
    crate::environments::read(&a, &p, &id).await?;
    let page = crate::pages::Page::parse(&q)?;
    let rows=sqlx::query("SELECT t.id,t.env,t.kind,t.done,t.result,t.created,t.completed_at,e.state AS environment_state FROM asb_tasks t JOIN asb_env e ON e.id=t.env WHERE e.project=$1 AND e.id=$2 AND t.kind IN('snapshot','pause','resume') AND($3='' OR(t.created,t.id)<(SELECT created,id FROM asb_tasks WHERE id=$3 AND env=$2)) ORDER BY t.created DESC,t.id DESC LIMIT $4").bind(&p).bind(&id).bind(&page.cursor).bind(page.limit+1).fetch_all(&a.db).await?;
    let items: Vec<_> = rows
        .iter()
        .take(page.limit as usize)
        .map(lifecycle_view)
        .collect();
    let next = if rows.len() > page.limit as usize {
        items
            .last()
            .and_then(|v| v["task_id"].as_str())
            .map(str::to_owned)
    } else {
        None
    };
    Ok(data(json!({"items":items,"next_cursor":next})))
}
pub async fn evidence_policy(State(a): State<App>, Path(p): Path<String>, h: HeaderMap) -> Reply {
    scope(&a, &h, &p).await?;
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(config->'required_evidence','[]'::jsonb) FROM asb_projects WHERE id=$1",
    )
    .bind(p)
    .fetch_one(&a.db)
    .await?;
    Ok(data(json!({"required_evidence":v})))
}
pub async fn set_evidence(
    State(a): State<App>,
    Path(p): Path<String>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Reply {
    admin(&a, &h)?;
    let keys = v["required_evidence"].as_array().ok_or_else(Problem::bad)?;
    if !keys
        .iter()
        .all(|k| k == "workspace_diff" || k == "egress_destination")
    {
        return Err(Problem::bad());
    }
    sqlx::query("UPDATE asb_projects SET config=config||$2 WHERE id=$1")
        .bind(p)
        .bind(json!({"required_evidence":keys}))
        .execute(&a.db)
        .await?;
    Ok(data(v))
}
pub async fn storage_policy(State(a): State<App>, Path(p): Path<String>, h: HeaderMap) -> Reply {
    scope(&a, &h, &p).await?;
    let cfg: Value = sqlx::query_scalar("SELECT config FROM asb_projects WHERE id=$1")
        .bind(&p)
        .fetch_one(&a.db)
        .await?;
    let used:i64=sqlx::query_scalar("SELECT coalesce(sum(size),0)::bigint FROM asb_files f JOIN asb_ops o ON o.id=f.op WHERE o.project=$1 AND f.state IN ('staged','ready')").bind(p).fetch_one(&a.db).await?;
    let max = cfg["storage_bytes"].as_i64().unwrap_or(1 << 30);
    Ok(data(
        json!({"output_storage":{"limit_bytes":max,"max_file_bytes":cfg["file_limit_bytes"].as_i64().unwrap_or(256<<20)},"capture_limits":{"stdout_bytes":65536,"optional_diff_bytes":262144},"usage":{"used_bytes":used,"reserved_bytes":0,"available_bytes":(max-used).max(0)},"retention_days":7}),
    ))
}
pub async fn set_storage(
    State(a): State<App>,
    Path(p): Path<String>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Reply {
    admin(&a, &h)?;
    let cfg = &v["output_storage"];
    let n = cfg["limit_bytes"]
        .as_i64()
        .filter(|n| *n > 0)
        .ok_or_else(Problem::bad)?;
    let f = cfg["max_file_bytes"]
        .as_i64()
        .filter(|n| *n > 0 && *n <= 256 << 20)
        .ok_or_else(Problem::bad)?;
    sqlx::query("UPDATE asb_projects SET config=config||$2 WHERE id=$1")
        .bind(&p)
        .bind(json!({"storage_bytes":n,"file_limit_bytes":f}))
        .execute(&a.db)
        .await?;
    storage_policy(State(a), Path(p), h).await
}
pub async fn reconcile(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
) -> Reply {
    scope(&a, &h, &p).await?;
    operations::record(&a, &p, &id).await?;
    sqlx::query("UPDATE asb_tasks SET due=now() WHERE op=$1 AND NOT done")
        .bind(&id)
        .execute(&a.db)
        .await?;
    Ok(data(operations::read(&a, &p, &id).await?))
}
pub async fn source_content(
    State(a): State<App>,
    Path((m, p, id)): Path<(String, String, String)>,
    Extension(peer): Extension<Identity>,
) -> Api<Response> {
    let ok:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM asb_env e JOIN asb_managers m ON e.manager=m.id WHERE m.id=$1 AND m.fingerprint=$2 AND e.project=$3 AND e.spec->'workspace_source'->>'source_id'=$4 AND e.state='provisioning')").bind(m).bind(peer.0).bind(&p).bind(&id).fetch_one(&a.db).await?;
    if !ok {
        return Err(Problem::forbidden());
    }
    Ok(a.objects
        .get(&format!("sources/{p}/{id}"))
        .await
        .map_err(|_| Problem::missing())?
        .into_response())
}
pub async fn events(
    State(a): State<App>,
    Path((attempt, source)): Path<(String, String)>,
    Extension(peer): Extension<Identity>,
    Json(v): Json<Value>,
) -> Reply {
    if !matches!(
        source.as_str(),
        "executor" | "manager" | "workspace" | "egress"
    ) {
        return Err(Problem::bad());
    }
    let mut tx = transaction(&a).await?;
    let op:String=sqlx::query_scalar("SELECT o.id FROM asb_ops o JOIN asb_env e ON e.id=o.env JOIN asb_managers m ON m.id=e.manager WHERE o.attempt=$1 AND m.fingerprint=$2 AND m.revision=e.revision").bind(&attempt).bind(peer.0).fetch_one(&mut *tx).await?;
    if v["operation_id"] != op {
        return Err(Problem::conflict());
    }
    for e in v["events"]
        .as_array()
        .filter(|v| v.len() <= 256)
        .ok_or_else(Problem::bad)?
    {
        if e["source"] != source
            || e["operation_id"] != op
            || e["attempt_id"] != attempt
            || e["event_id"].as_str().is_none_or(str::is_empty)
            || e["occurred_at"]
                .as_str()
                .and_then(|v| chrono::DateTime::parse_from_rfc3339(v).ok())
                .is_none()
        {
            return Err(Problem::bad());
        }
        let n = e["source_seq"]
            .as_i64()
            .filter(|n| *n > 0 && *n <= 100000)
            .ok_or_else(Problem::bad)?;
        event(&mut tx, &op, &source, n, e.clone()).await?;
    }
    if let Some(tail) = v["final_seq"].as_i64() {
        crate::evidence::seal(&mut tx, &op, &source, tail).await?;
    }
    tx.commit().await?;
    Ok(data(json!({"accepted":true})))
}
