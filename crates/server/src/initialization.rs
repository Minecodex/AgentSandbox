use crate::base::*;
use serde_json::{Value, json};
use sqlx::Row;
pub async fn bind(
    tx: &mut Tx<'_>,
    p: &str,
    id: &str,
    v: &Value,
    h: &axum::http::HeaderMap,
) -> Api<()> {
    let Some(session) = v["session_id"].as_str() else {
        return Ok(());
    };
    ident(session)?;
    let labels: Option<Vec<asb_protocol::Label>> = v
        .get("session_labels")
        .filter(|v| !v.is_null())
        .map(|v| serde_json::from_value(v.clone()))
        .transpose()
        .map_err(|_| Problem::bad())?;
    if labels.as_ref().is_some_and(|v| !asb_protocol::labels_ok(v)) {
        return Err(Problem::bad());
    }
    let old: Option<String> = sqlx::query_scalar("SELECT create_session FROM asb_env WHERE id=$1")
        .bind(id)
        .fetch_one(&mut **tx)
        .await?;
    if old.as_deref().is_some_and(|s| s != session) {
        return Err(Problem::conflict());
    }
    if old.is_some() {
        return Ok(());
    }
    crate::retention::prepare(tx, p, session).await?;
    touch(tx, p, session, labels.map(|v| json!(v))).await?;
    let trace = asb_protocol::trace(h.get("traceparent").and_then(|v| v.to_str().ok()))
        .map_err(|_| Problem::bad())?;
    sqlx::query(
        "UPDATE asb_env SET create_session=$2,create_trace=coalesce(create_trace,$3)WHERE id=$1",
    )
    .bind(id)
    .bind(session)
    .bind(trace)
    .execute(&mut **tx)
    .await?;
    Ok(())
}
pub fn projected(row: &sqlx::postgres::PgRow) -> Value {
    let mut init: Value = row.get("initialization");
    let trace: Option<Value> = row.get("create_trace");
    init["trace"] = trace.clone().unwrap_or(Value::Null);
    if let Some(steps) = init["steps"].as_array_mut() {
        for step in steps {
            if let Some(parent) = &trace {
                let digest = asb_protocol::digest(step["command_id"].as_str().unwrap_or(""));
                step["trace"] = json!({"trace_id":parent["trace_id"],"parent_span_id":parent["span_id"],"span_id":&digest[..16],"trace_flags":parent["trace_flags"]});
            }
        }
    }
    init
}
pub async fn list(
    axum::extract::State(a): axum::extract::State<App>,
    axum::extract::Path((p, s)): axum::extract::Path<(String, String)>,
    h: axum::http::HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::BTreeMap<String, String>>,
) -> Api<axum::Json<Value>> {
    scope(&a, &h, &p).await?;
    let page = crate::pages::Page::parse(&q)?;
    let rows=sqlx::query("SELECT e.* FROM asb_env e JOIN asb_sessions s ON(s.project,s.id)=(e.project,e.create_session)WHERE e.project=$1 AND e.create_session=$2 AND e.spec ? 'initialization' AND(s.touched+interval '7 days'>now() OR asb_session_active(s.project,s.id))AND($3='' OR(e.created,e.id)>(SELECT created,id FROM asb_env WHERE project=$1 AND id=$3))ORDER BY e.created,e.id LIMIT $4").bind(p).bind(s).bind(&page.cursor).bind(page.limit+1).fetch_all(&a.db).await?;
    let items = rows
        .iter()
        .take(page.limit as usize)
        .map(crate::environments::project_env)
        .collect::<Vec<_>>();
    let next = if rows.len() > page.limit as usize {
        items.last().map(|v| v["sandbox_id"].clone())
    } else {
        None
    };
    Ok(data(json!({"items":items,"next_cursor":next})))
}

pub async fn slots(tx: &mut Tx<'_>, project: &str, except: &str) -> Api<i64> {
    Ok(sqlx::query_scalar("SELECT (SELECT count(*) FROM asb_ops WHERE project=$1 AND state IN('provisioning','running','unknown'))+(SELECT count(*) FROM asb_env e WHERE e.project=$1 AND e.id<>$2 AND e.state IN('provisioning','draining') AND e.spec ? 'initialization' AND NOT EXISTS(SELECT 1 FROM asb_ops o WHERE o.env=e.id AND o.state IN('provisioning','running','unknown')))").bind(project).bind(except).fetch_one(&mut **tx).await?)
}
