use crate::base::*;
use axum::{
    Json,
    extract::{Path, Query, State},
    http::HeaderMap,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
pub async fn sample(tx: &mut Tx<'_>, m: &str, r: &Value) -> Api<()> {
    for node in r["nodes"].as_array().into_iter().flatten().take(512) {
        let Some(at) = node["sampled_at"].as_str() else {
            continue;
        };
        sqlx::query("INSERT INTO asb_node_samples(manager,node,sampled_at,scope,metrics) VALUES($1,$2,$3::text::timestamptz,$4,$5) ON CONFLICT DO NOTHING").bind(m).bind(str_at(node,"id")?).bind(at).bind(str_at(node,"scope")?).bind(&node["metrics"]).execute(&mut **tx).await?;
    }
    Ok(())
}
pub async fn history(
    State(a): State<App>,
    Path((m, node)): Path<(String, String)>,
    h: HeaderMap,
    Query(q): Query<BTreeMap<String, String>>,
) -> Api<Json<Value>> {
    admin(&a, &h)?;
    let minutes = q
        .get("minutes")
        .and_then(|s| s.parse::<i32>().ok())
        .unwrap_or(30)
        .clamp(1, 1440);
    let rows:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('sampled_at',sampled_at,'metrics',metrics,'scope',scope) FROM (SELECT * FROM asb_node_samples WHERE manager=$1 AND node=$2 AND sampled_at>=now()-$3*interval '1 minute' ORDER BY sampled_at DESC LIMIT 1440)n ORDER BY sampled_at").bind(m).bind(node).bind(minutes as f64).fetch_all(&a.db).await?;
    Ok(data(json!({"items":rows})))
}

pub async fn workload(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
) -> Api<Json<Value>> {
    scope(&a, &h, &p).await?;
    crate::environments::read(&a, &p, &id).await?;
    let rows:Vec<Value>=sqlx::query_scalar("SELECT metrics FROM (SELECT metrics,sampled_at FROM asb_instance_samples WHERE env=$1 ORDER BY sampled_at DESC LIMIT 120)v ORDER BY sampled_at").bind(id).fetch_all(&a.db).await?;
    Ok(data(json!({"items":rows})))
}
