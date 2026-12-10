use crate::base::*;
use serde_json::{Value, json};
use sqlx::{Postgres, QueryBuilder};
use std::collections::BTreeMap;
pub type Filters = BTreeMap<String, String>;
pub type Sql = QueryBuilder<'static, Postgres>;
pub fn val<'a>(q: &'a Filters, k: &str) -> &'a str {
    q.get(k).map(String::as_str).unwrap_or("")
}
pub fn eq(sql: &mut Sql, column: &str, value: &str) {
    if !value.is_empty() {
        sql.push(" AND ")
            .push(column)
            .push("=")
            .push_bind(value.to_owned());
    }
}
pub fn contains(sql: &mut Sql, column: &str, value: &str) {
    if !value.is_empty() {
        sql.push(" AND strpos(lower(")
            .push(column)
            .push("),lower(")
            .push_bind(value.to_owned())
            .push("))>0");
    }
}
pub fn labels(q: &Filters, key: &str) -> Api<Value> {
    let raw = val(q, key);
    if raw.is_empty() {
        return Ok(json!([]));
    }
    let labels: Vec<asb_protocol::Label> = serde_json::from_str(raw).map_err(|_| Problem::bad())?;
    if !asb_protocol::labels_ok(&labels) {
        return Err(Problem::bad());
    }
    Ok(json!(labels))
}
pub const DELIVERY: &str = "CASE WHEN o.attempt IS NULL OR o.state IN('waiting','blocked','timedOut','queue_cancelled') THEN 'none' ELSE coalesce(vp.delivery_state,'pending') END";
pub const TITLE: &str = "coalesce((SELECT l->>'value' FROM jsonb_array_elements(s.labels)l WHERE l->>'key'='title' AND l->>'value'<>'' LIMIT 1),s.id)";
pub const NAME: &str = "concat(o.id,' ',o.session,' ',o.request->'call'->>'type',' ',o.request->'call'->>'command',' ',o.request->'call'->>'path',' ',o.request->'call'->'http'->>'method',' ',split_part(o.request->'call'->'http'->>'path','?',1),' ',array_to_string(ARRAY(SELECT jsonb_array_elements_text(coalesce(o.request->'call'->'argv','[]'))),' '))";
pub const FROM_OPS: &str = " FROM asb_visible_ops o JOIN asb_env e ON e.id=o.env JOIN asb_sessions s ON(s.project,s.id)=(o.project,o.session) LEFT JOIN asb_observation_projection vp ON vp.op=o.id WHERE true";
pub fn op_filters(sql: &mut Sql, q: &Filters) -> Api<()> {
    eq(sql, "o.project", val(q, "project"));
    eq(sql, "o.session", val(q, "session"));
    eq(sql, "e.manager", val(q, "manager"));
    eq(sql, "e.node", val(q, "node"));
    if val(q, "sdk") == "unknown" {
        sql.push(" AND o.sdk IS NULL");
    } else {
        eq(sql, "o.sdk", val(q, "sdk"));
    }
    let state = val(q, "state");
    eq(
        sql,
        "CASE o.state WHEN 'queue_cancelled' THEN 'cancelled' WHEN 'error' THEN 'failed' ELSE o.state END",
        state,
    );
    contains(sql, &format!("concat({NAME},' ',{TITLE})"), val(q, "q"));
    contains(sql, TITLE, val(q, "title"));
    for (key, column) in [
        ("sessionTags", "s.labels"),
        ("callTags", "coalesce(o.request->'call'->'labels','[]')"),
    ] {
        let v = labels(q, key)?;
        if v != json!([]) {
            sql.push(" AND ").push(column).push(" @> ").push_bind(v);
        }
    }
    let evidence = val(q, "evidence");
    if evidence == "partial" {
        sql.push(
            " AND (jsonb_array_length(o.capture_gaps)>0 OR o.result->>'diff_complete'='false')",
        );
    } else if !evidence.is_empty() {
        eq(sql, DELIVERY, evidence);
    }
    if val(q, "tab") == "attention" {
        sql.push(" AND (o.state IN ('failed','unknown','timedOut','blocked','error') OR ")
            .push(DELIVERY)
            .push(" IN ('gap','conflict') OR (o.created<now()-interval '30 seconds' AND ")
            .push(DELIVERY)
            .push("='pending'))");
    }
    Ok(())
}
pub fn rejection_filters(sql: &mut Sql, q: &Filters) -> Api<()> {
    eq(sql, "r.project", val(q, "project"));
    eq(sql, "r.session", val(q, "session"));
    if ["manager", "node", "evidence"]
        .iter()
        .any(|k| !val(q, k).is_empty())
        || !matches!(val(q, "sdk"), "" | "unknown")
        || !matches!(val(q, "state"), "" | "rejected")
    {
        sql.push(" AND false");
    }
    contains(
        sql,
        &format!("concat(r.operation_name,' ',r.id,' ',r.session,' ',{TITLE})"),
        val(q, "q"),
    );
    contains(sql, TITLE, val(q, "title"));
    for (key, col) in [("sessionTags", "s.labels"), ("callTags", "r.labels")] {
        let v = labels(q, key)?;
        if v != json!([]) {
            sql.push(" AND ").push(col).push(" @> ").push_bind(v);
        }
    }
    Ok(())
}
pub fn env_filters(sql: &mut Sql, q: &Filters) {
    eq(sql, "e.project", val(q, "project"));
    eq(sql, "e.state", val(q, "state"));
    eq(sql, "e.manager", val(q, "manager"));
    if val(q, "type") == "job" {
        sql.push(" AND e.one_shot");
    } else if val(q, "type") == "managed" {
        sql.push(" AND NOT e.one_shot");
    }
    eq(
        sql,
        "CASE WHEN e.spec->>'mode'='attach' THEN 'attached' ELSE 'created' END",
        val(q, "origin"),
    );
    contains(
        sql,
        "concat(e.name,' ',e.id,' ',e.native,' ',e.node)",
        val(q, "q"),
    );
    if !val(q, "metadataKey").is_empty() || !val(q, "metadataValue").is_empty() {
        sql.push(" AND EXISTS(SELECT 1 FROM jsonb_each_text(coalesce(e.spec->'metadata','{}')) tag WHERE true");
        eq(sql, "tag.key", val(q, "metadataKey"));
        eq(sql, "tag.value", val(q, "metadataValue"));
        sql.push(")");
    }
}
