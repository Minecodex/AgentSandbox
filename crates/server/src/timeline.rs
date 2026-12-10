use crate::{base::*, operations};
use serde_json::{Value, json};
use sqlx::Row;
use std::collections::BTreeMap;
pub fn rejection(r: Value) -> Value {
    json!({"request_id":r["id"],"project_id":r["project"],"session_id":r["session"],"idempotency_key":r["step_key"],"state":"rejected","intent":r["intent"].as_str().unwrap_or("dispatch"),"source":"platform","received_at":r["created"],"reason_code":r["reason"],"operation_name":r["operation_name"].as_str().unwrap_or("submit"),"session_labels":r.get("session_labels").cloned().unwrap_or(json!([])),"labels":r.get("labels").cloned().unwrap_or(json!([]))})
}
pub async fn session(a: &App, p: &str, s: &str, q: &BTreeMap<String, String>) -> Api<Value> {
    let row=sqlx::query("SELECT labels,touched,touched+interval '7 days' AS expires,asb_session_active(s.project,s.id) AS active FROM asb_sessions s WHERE project=$1 AND id=$2").bind(p).bind(s).fetch_one(&a.db).await?;
    let touched: chrono::DateTime<chrono::Utc> = row.get("touched");
    let expires: chrono::DateTime<chrono::Utc> = row.get("expires");
    let active: bool = row.get("active");
    if !active && expires <= chrono::Utc::now() {
        return Err(Problem::missing());
    }
    let labels: Value = row.get("labels");
    let title = labels
        .as_array()
        .and_then(|ls| ls.iter().find(|l| l["key"] == "title"))
        .and_then(|l| l["value"].as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(s);
    let page = crate::pages::Page::parse(q)?;
    let rows=sqlx::query("WITH receipts AS(SELECT id,created,'operation'::text AS kind FROM asb_visible_ops WHERE project=$1 AND session=$2 UNION ALL SELECT id,created,'rejection'::text AS kind FROM asb_rejections WHERE project=$1 AND session=$2) SELECT * FROM receipts WHERE($3='' OR(created,id)>(SELECT created,id FROM receipts WHERE id=$3)) ORDER BY created,id LIMIT $4").bind(p).bind(s).bind(&page.cursor).bind(page.limit+1).fetch_all(&a.db).await?;
    let mut items = vec![];
    let mut events = vec![];
    let mut ids = vec![];
    for r in rows.iter().take(page.limit as usize) {
        let id: String = r.get("id");
        if r.get::<String, _>("kind") == "operation" {
            ids.push(id.clone());
            let v = operations::read(a, p, &id).await?;
            let queued = v.get("attempt_id").is_none();
            events.push(json!({"kind":if queued{"queued"}else{"admitted"},"record_id":id,"occurred_at":if queued{&v["enqueued_at"]}else{&v["accepted_at"]}}));
            if let Some(at) = v["execution"]["confirmed_at"].as_str() {
                events.push(json!({"kind":"outcomeConfirmed","record_id":id,"occurred_at":at}));
            }
            items.push(json!({"kind":if queued{"queue"}else{"operation"},"receipt":v}));
        } else {
            let v: Value = sqlx::query_scalar(
                "SELECT to_jsonb(r) FROM asb_rejections r WHERE id=$1 AND project=$2",
            )
            .bind(&id)
            .bind(p)
            .fetch_one(&a.db)
            .await?;
            let v = rejection(v);
            events.push(json!({"kind":"rejected","record_id":id,"occurred_at":v["received_at"]}));
            items.push(json!({"kind":"rejection","receipt":v}));
        }
    }
    let observed:Vec<Value>=sqlx::query_scalar("SELECT body||jsonb_build_object('event_id',e.op||'/'||source||'/'||seq,'operation_id',o.id,'attempt_id',o.attempt,'source',source,'source_seq',seq,'occurred_at',coalesce(body->>'occurred_at',to_jsonb(o.created)#>>'{}'),'summary',coalesce(body->>'summary',body->>'path',body->>'kind'),'sandbox_id',o.env) FROM asb_events e JOIN asb_visible_ops o ON o.id=e.op WHERE o.project=$1 AND o.session=$2 AND o.id=ANY($3) ORDER BY o.created,source,seq").bind(p).bind(s).bind(&ids).fetch_all(&a.db).await?;
    events.extend(
        observed
            .into_iter()
            .map(|v| json!({"kind":"evidence","event":v})),
    );
    events.sort_by_key(|v| {
        v["occurred_at"]
            .as_str()
            .or(v["event"]["occurred_at"].as_str())
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
    });
    let summary=sqlx::query("SELECT count(*) AS operations,count(DISTINCT env) AS workspaces,count(*) FILTER(WHERE state='failed' OR state='error') AS failed,count(*) FILTER(WHERE started IS NOT NULL) AS executed,count(*) FILTER(WHERE state='waiting') AS waiting,min(created) AS first FROM asb_visible_ops WHERE project=$1 AND session=$2").bind(p).bind(s).fetch_one(&a.db).await?;
    let rejected: i64 =
        sqlx::query_scalar("SELECT count(*) FROM asb_rejections WHERE project=$1 AND session=$2")
            .bind(p)
            .bind(s)
            .fetch_one(&a.db)
            .await?;
    let rejected_start: Option<chrono::DateTime<chrono::Utc>> = sqlx::query_scalar(
        "SELECT min(created) FROM asb_rejections WHERE project=$1 AND session=$2",
    )
    .bind(p)
    .bind(s)
    .fetch_one(&a.db)
    .await?;
    let first: Option<chrono::DateTime<chrono::Utc>> = summary.get("first");
    let context=sqlx::query("SELECT count(*) FILTER(WHERE kind='data')AS channels,count(*) FILTER(WHERE kind='environment')AS environments,min(at)AS first FROM(SELECT started AS at,'data'AS kind FROM asb_data_access WHERE project=$1 AND session=$2 UNION ALL SELECT created,'environment' FROM asb_env WHERE project=$1 AND create_session=$2) activity").bind(p).bind(s).fetch_one(&a.db).await?;
    let context_start: Option<chrono::DateTime<chrono::Utc>> = context.get("first");
    let first = [first, rejected_start, context_start]
        .into_iter()
        .flatten()
        .min();
    let workspaces:i64=sqlx::query_scalar("SELECT count(*) FROM(SELECT env FROM asb_visible_ops WHERE project=$1 AND session=$2 UNION SELECT env FROM asb_data_access WHERE project=$1 AND session=$2 UNION SELECT id FROM asb_env WHERE project=$1 AND create_session=$2)workspaces").bind(p).bind(s).fetch_one(&a.db).await?;
    let file_count:i64=sqlx::query_scalar("SELECT count(DISTINCT(o.env,e.body->>'path')) FROM asb_events e JOIN asb_visible_ops o ON o.id=e.op WHERE o.project=$1 AND o.session=$2 AND e.body->>'kind'='file'").bind(p).bind(s).fetch_one(&a.db).await?;
    let changed:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('sandbox_id',o.env,'path',e.body->>'path','operation_id',min(o.id)) FROM asb_events e JOIN asb_visible_ops o ON o.id=e.op WHERE o.project=$1 AND o.session=$2 AND e.body->>'kind'='file' GROUP BY o.env,e.body->>'path' ORDER BY e.body->>'path',o.env LIMIT 200").bind(p).bind(s).fetch_all(&a.db).await?;
    let peak:i64=sqlx::query_scalar("WITH points AS(SELECT started AS at,1 AS delta FROM asb_visible_ops WHERE project=$1 AND session=$2 AND started IS NOT NULL UNION ALL SELECT coalesce(ended,terminal_at),-1 FROM asb_visible_ops WHERE project=$1 AND session=$2 AND started IS NOT NULL AND coalesce(ended,terminal_at) IS NOT NULL) SELECT coalesce(max(n),0)::bigint FROM(SELECT sum(delta) OVER(ORDER BY at,delta ROWS UNBOUNDED PRECEDING) n FROM points)running").bind(p).bind(s).fetch_one(&a.db).await?;
    let next = if rows.len() > page.limit as usize {
        items
            .last()
            .and_then(|v| {
                v["receipt"]["operation_id"]
                    .as_str()
                    .or(v["receipt"]["request_id"].as_str())
            })
            .map(str::to_owned)
    } else {
        None
    };
    Ok(
        json!({"project_id":p,"session_id":s,"title":title,"items":items,"events":events,"next_cursor":next,"summary":{"workspaces":workspaces,"data_channels":context.get::<i64,_>("channels"),"created_sandboxes":context.get::<i64,_>("environments"),"observed_files":file_count,"failed_operations":summary.get::<i64,_>("failed"),"executed_operations":summary.get::<i64,_>("executed"),"rejected_requests":rejected,"waiting_calls":summary.get::<i64,_>("waiting"),"requests":summary.get::<i64,_>("operations")+rejected,"elapsed_ms":first.map(|t|(touched-t).num_milliseconds().max(0)).unwrap_or(0),"peak_concurrency":peak,"changed_files":changed,"changed_files_truncated":file_count>200},"retention":{"days":7,"last_activity_at":touched,"expires_at":expires,"active":active}}),
    )
}
