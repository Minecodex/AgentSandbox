use crate::{base::*, operations};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::HeaderMap,
};
use serde_json::{Value, json};
use sqlx::Row;
use std::collections::BTreeMap;
type Reply = Api<Json<Value>>;
pub use crate::evidence::projection;
pub async fn evidence(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
) -> Reply {
    scope(&a, &h, &p).await?;
    let (o, _) = operations::record(&a, &p, &id).await?;
    let items:Vec<Value>=sqlx::query_scalar("SELECT body||jsonb_build_object('event_id',op||'/'||source||'/'||seq,'operation_id',op,'attempt_id',$2::text,'source',source,'source_seq',seq,'occurred_at',coalesce(body->>'occurred_at',$3::text),'summary',coalesce(body->>'summary',body->>'path',kind.txt)) FROM asb_events CROSS JOIN LATERAL(SELECT body->>'kind' txt) kind WHERE op=$1 ORDER BY coalesce(body->>'occurred_at',$3::text),source,seq")
        .bind(&id).bind(o["attempt"].as_str()).bind(o["created"].as_str()).fetch_all(&a.db).await?;
    Ok(data(
        json!({"items":items,"projection":projection(&a,&id,&o["result"]).await?,"next_cursor":null}),
    ))
}
pub async fn replay(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
) -> Reply {
    scope(&a, &h, &p).await?;
    operations::record(&a, &p, &id).await?;
    sqlx::query("UPDATE asb_outbox SET indexed=false WHERE op=$1")
        .bind(&id)
        .execute(&a.db)
        .await?;
    Ok(data(json!({"operation_id":id,"state":"pending"})))
}
pub async fn by_key(
    State(a): State<App>,
    Path(p): Path<String>,
    h: HeaderMap,
    Query(q): Query<BTreeMap<String, String>>,
) -> Reply {
    scope(&a, &h, &p).await?;
    let k = q
        .get("key")
        .or(q.get("idempotency_key"))
        .ok_or_else(Problem::bad)?;
    let id: Option<String> =
        sqlx::query_scalar("SELECT id FROM asb_ops WHERE project=$1 AND key=$2")
            .bind(&p)
            .bind(k)
            .fetch_optional(&a.db)
            .await?;
    let rejections: Vec<Value> = sqlx::query_scalar(
        "SELECT to_jsonb(r) FROM asb_rejections r WHERE project=$1 AND step_key=$2 AND EXISTS(SELECT 1 FROM asb_sessions s WHERE (s.project,s.id)=(r.project,r.session) AND (s.touched+interval '7 days'>now() OR asb_session_active(s.project,s.id)))",
    )
    .bind(&p)
    .bind(k)
    .fetch_all(&a.db)
    .await?;
    let rejections: Vec<_> = rejections
        .into_iter()
        .map(crate::timeline::rejection)
        .collect();
    if id.is_none() && rejections.is_empty() {
        return Err(Problem::missing());
    }
    let mut reply = json!({"operation":null,"queue":null,"rejections":rejections});
    if let Some(id) = id {
        let v = operations::read(&a, &p, &id).await?;
        let field = if v.get("attempt_id").is_some() {
            "operation"
        } else {
            "queue"
        };
        reply[field] = v;
    }
    Ok(data(reply))
}
pub async fn rejections(
    State(a): State<App>,
    Path(p): Path<String>,
    h: HeaderMap,
    Query(q): Query<BTreeMap<String, String>>,
) -> Reply {
    scope(&a, &h, &p).await?;
    let page = crate::pages::Page::parse(&q)?;
    let mut rows:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(r)||jsonb_build_object('session_labels',s.labels) FROM asb_rejections r JOIN asb_sessions s ON(s.project,s.id)=(r.project,r.session)
        WHERE r.project=$1 AND (s.touched+interval '7 days'>now() OR EXISTS(SELECT 1 FROM asb_visible_ops o WHERE (o.project,o.session)=(s.project,s.id)))
        AND ($2='' OR (r.created,r.id)<(SELECT t.created,t.id FROM asb_rejections t WHERE t.id=$2 AND t.project=$1)) ORDER BY r.created DESC,r.id DESC LIMIT $3")
        .bind(&p).bind(&page.cursor).bind(page.limit+1).fetch_all(&a.db).await?;
    let next = if rows.len() > page.limit as usize {
        rows.pop();
        rows.last()
            .and_then(|v| v["id"].as_str())
            .map(str::to_owned)
    } else {
        None
    };
    Ok(data(
        json!({"items":rows.into_iter().map(crate::timeline::rejection).collect::<Vec<_>>(),"next_cursor":next}),
    ))
}
pub async fn rejected(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
) -> Reply {
    scope(&a, &h, &p).await?;
    Ok(data(crate::timeline::rejection(
        sqlx::query_scalar("SELECT to_jsonb(r) FROM asb_rejections r WHERE project=$1 AND id=$2 AND EXISTS(SELECT 1 FROM asb_sessions s WHERE (s.project,s.id)=(r.project,r.session) AND (s.touched+interval '7 days'>now() OR EXISTS(SELECT 1 FROM asb_visible_ops o WHERE (o.project,o.session)=(s.project,s.id))))")
            .bind(p)
            .bind(id)
            .fetch_one(&a.db)
            .await?,
    )))
}
pub async fn sessions(State(a): State<App>, Path(p): Path<String>, h: HeaderMap) -> Reply {
    scope(&a, &h, &p).await?;
    let v:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(s)||jsonb_build_object('expires_at',touched+interval '7 days') FROM asb_sessions s WHERE project=$1 AND (touched+interval '7 days'>now() OR EXISTS(SELECT 1 FROM asb_visible_ops o WHERE (o.project,o.session)=(s.project,s.id))) ORDER BY touched DESC LIMIT 500").bind(p).fetch_all(&a.db).await?;
    Ok(data(json!({"items":v})))
}
pub async fn timeline(
    State(a): State<App>,
    Path((p, s)): Path<(String, String)>,
    h: HeaderMap,
    Query(q): Query<BTreeMap<String, String>>,
) -> Reply {
    scope(&a, &h, &p).await?;
    Ok(data(crate::timeline::session(&a, &p, &s, &q).await?))
}
pub async fn retention(a: &App) -> Api<()> {
    let mut tx = transaction(a).await?;
    sqlx::query("DELETE FROM asb_instance_samples WHERE sampled_at<now()-interval '7 days'")
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM asb_node_samples WHERE sampled_at<now()-interval '7 days'")
        .execute(&mut *tx)
        .await?;
    let sessions=sqlx::query("SELECT project,id FROM asb_sessions s WHERE touched<=now()-interval '7 days' AND NOT asb_session_active(s.project,s.id) LIMIT 64").fetch_all(&mut *tx).await?;
    for r in sessions {
        let p: &str = r.get("project");
        let s: &str = r.get("id");
        crate::retention::retire(&mut tx, p, s).await?;
    }
    sqlx::query("DELETE FROM asb_rejections WHERE created<now()-interval '7 days' AND NOT EXISTS(SELECT 1 FROM asb_sessions s WHERE (s.project,s.id)=(asb_rejections.project,asb_rejections.session))").execute(&mut *tx).await?;
    sqlx::query("UPDATE asb_env e SET history_hidden=true,key='expired/'||id,signature='',name=id,spec=spec-'metadata'-'workspace_source',release_info='{}' WHERE NOT history_hidden AND state='terminated' AND released<now()-interval '7 days' AND NOT EXISTS(SELECT 1 FROM asb_ops o WHERE o.env=e.id) AND NOT EXISTS(SELECT 1 FROM asb_data_access d WHERE d.env=e.id)").execute(&mut *tx).await?;
    for sql in [
        "DELETE FROM asb_tasks t USING asb_env e WHERE e.id=t.env AND e.history_hidden AND t.done",
        "DELETE FROM asb_shells s USING asb_env e WHERE e.id=s.env AND e.history_hidden",
        "DELETE FROM asb_env e WHERE e.history_hidden AND NOT EXISTS(SELECT 1 FROM asb_tasks t WHERE t.env=e.id) AND NOT EXISTS(SELECT 1 FROM asb_ops o WHERE o.env=e.id)",
    ] {
        sqlx::query(sql).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    let keys: Vec<String> = sqlx::query_scalar("SELECT key FROM asb_gc_objects LIMIT 16")
        .fetch_all(&a.db)
        .await?;
    for k in keys {
        if a.objects.delete(&k).await.is_ok() {
            sqlx::query("DELETE FROM asb_gc_objects WHERE key=$1")
                .bind(k)
                .execute(&a.db)
                .await?;
        }
    }
    Ok(())
}
