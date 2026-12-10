use crate::{base::*, operations};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use sqlx::Row;
use std::collections::BTreeMap;
type Reply = Api<Json<Value>>;
pub async fn shell_create(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Reply {
    scope(&a, &h, &p).await?;
    let cwd = v["cwd"].as_str().unwrap_or("/workspace");
    if cwd != "/workspace"
        && !cwd
            .strip_prefix("/workspace/")
            .is_some_and(asb_protocol::relative_path)
    {
        return Err(Problem::bad());
    }
    let mut tx = transaction(&a).await?;
    let r=sqlx::query("SELECT e.manager,m.report,p.config FROM asb_env e JOIN asb_managers m ON e.manager=m.id JOIN asb_projects p ON p.id=e.project WHERE e.project=$1 AND e.id=$2 AND e.state='running' AND e.expires>now() AND m.enabled").bind(&p).bind(&id).fetch_one(&mut *tx).await?;
    if !allowed(&r.get("config"), r.get("manager")) {
        return Err(Problem::forbidden());
    }
    if !has(&r.get("report"), "shell") {
        return Err(Problem::unsupported());
    }
    let sid = asb_protocol::new_id();
    sqlx::query("INSERT INTO asb_shells(id,env,cwd,state) VALUES ($1,$2,$3,'opening')")
        .bind(&sid)
        .bind(&id)
        .bind(cwd)
        .execute(&mut *tx)
        .await?;
    task(
        &mut tx,
        &format!("shell_open/{sid}"),
        &id,
        None,
        r.get("manager"),
        "shell_open",
        json!({"id":sid,"cwd":cwd}),
    )
    .await?;
    tx.commit().await?;
    Ok(data(json!({"session_id":sid,"state":"opening","cwd":cwd})))
}
pub async fn shells(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
) -> Reply {
    scope(&a, &h, &p).await?;
    let items:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(s)||jsonb_build_object('session_id',s.id,'sandbox_id',e.id,'project_id',e.project) FROM asb_shells s JOIN asb_env e ON e.id=s.env WHERE e.project=$1 AND e.id=$2 ORDER BY s.created").bind(p).bind(id).fetch_all(&a.db).await?;
    Ok(data(json!({"items":items})))
}
pub async fn shell_get(
    State(a): State<App>,
    Path((p, id, s)): Path<(String, String, String)>,
    h: HeaderMap,
) -> Reply {
    scope(&a, &h, &p).await?;
    Ok(data(sqlx::query_scalar("SELECT jsonb_build_object('session_id',s.id,'sandbox_id',e.id,'project_id',e.project,'state',s.state,'cwd',s.cwd,'created_at',s.created,'closed_at',s.closed) FROM asb_shells s JOIN asb_env e ON e.id=s.env WHERE e.project=$1 AND e.id=$2 AND s.id=$3").bind(p).bind(id).bind(s).fetch_one(&a.db).await?))
}
pub async fn shell_close(
    State(a): State<App>,
    Path((p, id, s)): Path<(String, String, String)>,
    h: HeaderMap,
) -> Reply {
    scope(&a, &h, &p).await?;
    let mut tx = transaction(&a).await?;
    let m:String=sqlx::query_scalar("UPDATE asb_shells s SET state=CASE WHEN s.state='closed' THEN s.state ELSE 'closing' END FROM asb_env e WHERE s.env=e.id AND e.project=$1 AND e.id=$2 AND s.id=$3 RETURNING e.manager").bind(p).bind(&id).bind(&s).fetch_one(&mut *tx).await?;
    task(
        &mut tx,
        &format!("shell_close/{s}"),
        &id,
        None,
        &m,
        "shell_close",
        json!({"id":s}),
    )
    .await?;
    tx.commit().await?;
    Ok(data(json!({"session_id":s})))
}
async fn command(a: &App, p: &str, env: &str, native: &str) -> Api<Value> {
    let row=sqlx::query("SELECT to_jsonb(o) AS op,p.config,e.manager FROM asb_visible_ops o JOIN asb_env e ON e.id=o.env JOIN asb_projects p ON p.id=o.project JOIN asb_managers m ON m.id=e.manager AND m.revision=e.revision AND m.heartbeat>now()-interval '30 seconds' WHERE o.project=$1 AND o.env=$2 AND o.native=$3 AND e.state IN ('running','draining') AND p.enabled").bind(p).bind(env).bind(native).fetch_one(&a.db).await?;
    if !allowed(&row.get("config"), row.get("manager")) {
        return Err(Problem::forbidden());
    }
    Ok(row.get("op"))
}
pub async fn status(
    State(a): State<App>,
    Path((p, id, c)): Path<(String, String, String)>,
    h: HeaderMap,
) -> Reply {
    scope(&a, &h, &p).await?;
    let o = command(&a, &p, &id, &c).await?;
    if o["state"] == "unknown" {
        return Err(Problem::conflict());
    }
    Ok(data(
        json!({"id":c,"operation_id":o["id"],"sandbox_id":id,"content":o["request"]["call"]["argv"].as_array().map(|a|a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" ")).or_else(||o["request"]["call"]["command"].as_str().map(str::to_owned)).or_else(||o["request"]["call"]["type"].as_str().map(str::to_owned)),"running":o["terminal_at"].is_null(),"exit_code":o["result"]["exit_code"],"error":o["result"]["message"],"started_at":o["started"],"finished_at":o["ended"]}),
    ))
}
pub async fn interrupt(
    State(a): State<App>,
    Path((p, id, c)): Path<(String, String, String)>,
    h: HeaderMap,
) -> Reply {
    scope(&a, &h, &p).await?;
    let o = command(&a, &p, &id, &c).await?;
    Ok(data(
        operations::cancel_op(&a, &p, o["id"].as_str().unwrap()).await?,
    ))
}
pub async fn logs(
    State(a): State<App>,
    Path((p, id, c)): Path<(String, String, String)>,
    h: HeaderMap,
    Query(q): Query<BTreeMap<String, String>>,
) -> Api<Response> {
    scope(&a, &h, &p).await?;
    let o = command(&a, &p, &id, &c).await?;
    if o["background"] != true {
        return Err(Problem::unsupported());
    }
    let text = crate::logs::text(&a, o["id"].as_str().unwrap(), o["terminal_at"].is_null()).await?;
    let start = q
        .get("cursor")
        .map(|v| v.parse::<usize>())
        .transpose()
        .map_err(|_| Problem::bad())?
        .unwrap_or(0);
    if !text.is_char_boundary(start) {
        return Err(Problem::bad());
    }
    let mut end = (start + 4096).min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let mut r = text[start..end].to_owned().into_response();
    r.headers_mut()
        .insert("execd-commands-tail-cursor", HeaderValue::from(end));
    r.headers_mut().insert(
        "x-command-has-more",
        HeaderValue::from_static(if end < text.len() { "true" } else { "false" }),
    );
    Ok(r)
}
pub async fn renew(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Reply {
    scope(&a, &h, &p).await?;
    let minutes = v["minutes"]
        .as_i64()
        .filter(|n| (1..=1440).contains(n))
        .ok_or_else(Problem::bad)?;
    let r=sqlx::query("UPDATE asb_env e SET expires=expires+$3*interval '1 minute' FROM asb_projects p WHERE e.project=$1 AND p.id=e.project AND e.id=$2 AND (p.config->'manager_ids') ? e.manager AND p.enabled AND e.state IN ('running','paused') AND e.expires>now()").bind(&p).bind(&id).bind(minutes as f64).execute(&a.db).await?;
    if r.rows_affected() == 0 {
        return Err(Problem::conflict());
    }
    Ok(data(crate::environments::read(&a, &p, &id).await?))
}
