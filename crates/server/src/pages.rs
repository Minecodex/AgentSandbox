use crate::base::*;
use serde_json::Value;
use std::collections::BTreeMap;
pub struct Page {
    pub limit: i64,
    pub cursor: String,
}
impl Page {
    pub fn parse(q: &BTreeMap<String, String>) -> Api<Self> {
        let limit = q
            .get("limit")
            .map(|v| v.parse::<i64>())
            .transpose()
            .map_err(|_| Problem::bad())?
            .unwrap_or(50);
        if !(1..=250).contains(&limit) {
            return Err(Problem::bad());
        }
        let cursor = q.get("cursor").cloned().unwrap_or_default();
        if !cursor.is_empty() {
            ident(&cursor)?;
        }
        Ok(Self { limit, cursor })
    }
}
pub fn filter<'a>(q: &'a BTreeMap<String, String>, k: &str) -> &'a str {
    q.get(k).map(String::as_str).unwrap_or("")
}
pub async fn ops(
    a: &App,
    p: &str,
    q: &BTreeMap<String, String>,
) -> Api<(Vec<String>, Option<String>)> {
    let page = Page::parse(q)?;
    let mut ids:Vec<String>=sqlx::query_scalar("SELECT o.id FROM asb_visible_ops o JOIN asb_env e ON e.id=o.env JOIN asb_sessions s ON(s.project,s.id)=(o.project,o.session) WHERE o.project=$1 AND ($2='' OR o.session=$2) AND ($3='' OR o.env=$3) AND ($4='' OR e.manager=$4) AND ($5='' OR o.trace->>'trace_id'=$5) AND ($6='' OR coalesce((SELECT l->>'value' FROM jsonb_array_elements(s.labels)l WHERE l->>'key'='title' AND l->>'value'<>'' LIMIT 1),s.id) ILIKE '%'||$6||'%') AND ($7='' OR EXISTS(SELECT 1 FROM jsonb_array_elements(CASE $9::text WHEN 'session' THEN o.labels WHEN 'call' THEN o.request->'call'->'labels' ELSE o.labels||(o.request->'call'->'labels') END)l WHERE l->>'key'=$7 AND ($8='' OR l->>'value'=$8))) AND ($10='' OR (o.created,o.id)<(SELECT v.created,v.id FROM asb_visible_ops v WHERE v.project=$1 AND v.id=$10)) ORDER BY o.created DESC,o.id DESC LIMIT $11")
 .bind(p).bind(filter(q,"session_id")).bind(filter(q,"sandbox_id")).bind(filter(q,"manager_id")).bind(filter(q,"trace_id")).bind(filter(q,"session_title"))
 .bind(filter(q,"label_key")).bind(filter(q,"label_value")).bind(filter(q,"label_scope")).bind(&page.cursor).bind(page.limit+1).fetch_all(&a.db).await?;
    let more = ids.len() > page.limit as usize;
    if more {
        ids.pop();
    }
    let next = more.then(|| ids.last().cloned().unwrap());
    Ok((ids, next))
}
pub async fn envs(
    a: &App,
    p: &str,
    q: &BTreeMap<String, String>,
) -> Api<(Vec<Value>, Option<String>)> {
    let page = Page::parse(q)?;
    let mut meta: Value =
        serde_json::from_str(q.get("metadata").map(String::as_str).unwrap_or("{}"))
            .map_err(|_| Problem::bad())?;
    if !meta.is_object() || !meta.as_object().unwrap().values().all(Value::is_string) {
        return Err(Problem::bad());
    }
    if let Some(k) = q.get("metadata_key") {
        meta[k] = Value::String(filter(q, "metadata_value").into());
    }
    let rows=sqlx::query("SELECT * FROM asb_env e WHERE project=$1 AND NOT e.history_hidden AND ($2='' OR state=$2) AND (spec->'metadata') @> $3 AND ($4='' OR(e.created,e.id)<(SELECT created,id FROM asb_env WHERE project=$1 AND id=$4)) ORDER BY created DESC,id DESC LIMIT $5")
 .bind(p).bind(filter(q,"state")).bind(meta).bind(&page.cursor).bind(page.limit+1).fetch_all(&a.db).await?;
    let more = rows.len() > page.limit as usize;
    let out: Vec<_> = rows
        .iter()
        .take(page.limit as usize)
        .map(crate::environments::project_env)
        .collect();
    let next = if more {
        out.last()
            .and_then(|v| v["sandbox_id"].as_str())
            .map(str::to_owned)
    } else {
        None
    };
    Ok((out, next))
}
