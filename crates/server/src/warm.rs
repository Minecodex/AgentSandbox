use crate::{base::*, environments};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use serde_json::{Value, json};
use sqlx::Row;
fn identity(template: &Value, project: &Value, revision: i64) -> String {
    asb_protocol::digest(serde_json::to_vec(&json!([template, project, revision])).unwrap())
}
pub async fn list(State(a): State<App>, Path(p): Path<String>, h: HeaderMap) -> Api<Json<Value>> {
    scope(&a, &h, &p).await?;
    let items:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(w)||jsonb_build_object('ready',(SELECT count(*) FROM asb_env e WHERE e.warm_config=w.id AND NOT e.warm_claimed AND e.state='running' AND e.expires>now()+interval '1 minute'),'provisioning',(SELECT count(*) FROM asb_env e WHERE e.warm_config=w.id AND NOT e.warm_claimed AND e.state='provisioning'))FROM asb_warm_configs w WHERE w.project=$1 ORDER BY w.created DESC").bind(p).fetch_all(&a.db).await?;
    Ok(data(json!({"items":items,"next_cursor":null})))
}
pub async fn save(
    State(a): State<App>,
    Path(p): Path<String>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Api<Json<Value>> {
    scope(&a, &h, &p).await?;
    let id = v["id"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(asb_protocol::new_id);
    ident(&id)?;
    let name = str_at(&v, "name")?;
    let template = str_at(&v, "template_id")?;
    let manager = str_at(&v, "manager_id")?;
    let desired = v["desired"]
        .as_i64()
        .filter(|n| (0..=32).contains(n))
        .ok_or_else(Problem::bad)?;
    let ttl = v["ttl_minutes"].as_i64().unwrap_or(30);
    if name.is_empty() || name.len() > 160 || !(5..=1440).contains(&ttl) {
        return Err(Problem::bad());
    }
    let mut tx = transaction(&a).await?;
    let r=sqlx::query("SELECT t.spec,t.kind,p.config,m.report,m.revision FROM asb_templates t JOIN asb_projects p ON p.id=t.project CROSS JOIN asb_managers m WHERE t.project=$1 AND t.id=$2 AND m.id=$3 AND p.enabled AND m.enabled").bind(&p).bind(template).bind(manager).fetch_one(&mut *tx).await?;
    let spec: Value = r.get("spec");
    let cfg: Value = r.get("config");
    if !allowed(&cfg, manager) {
        return Err(Problem::forbidden());
    }
    if r.get::<String, _>("kind") != "template" || !supported(&spec, &cfg) {
        return Err(Problem::unsupported());
    }
    let existing: Option<String> =
        sqlx::query_scalar("SELECT project FROM asb_warm_configs WHERE id=$1")
            .bind(&id)
            .fetch_optional(&mut *tx)
            .await?;
    if existing.is_some_and(|x| x != p) {
        return Err(Problem::forbidden());
    }
    sqlx::query("INSERT INTO asb_warm_configs(id,project,name,template_id,manager,desired,ttl_minutes)VALUES($1,$2,$3,$4,$5,$6,$7)ON CONFLICT(id)DO UPDATE SET name=excluded.name,template_id=excluded.template_id,manager=excluded.manager,desired=excluded.desired,ttl_minutes=excluded.ttl_minutes,last_error=NULL").bind(&id).bind(&p).bind(name).bind(template).bind(manager).bind(desired).bind(ttl).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(data(json!({"id":id})))
}
pub async fn acquire(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Api<(StatusCode, Json<Value>)> {
    scope(&a, &h, &p).await?;
    if v.as_object().is_none_or(|m| {
        m.keys().any(|k| {
            !matches!(
                k.as_str(),
                "name" | "metadata" | "session_id" | "session_labels"
            )
        })
    }) {
        return Err(Problem::bad());
    }
    let name = str_at(&v, "name")?;
    if name.is_empty() || name.len() > 160 {
        return Err(Problem::bad());
    }
    let metadata: std::collections::BTreeMap<String, String> =
        serde_json::from_value(v.get("metadata").cloned().unwrap_or(json!({})))
            .map_err(|_| Problem::bad())?;
    if !asb_protocol::valid_metadata(&metadata) {
        return Err(Problem::bad());
    }
    let k = key(&h)?;
    let sig = asb_protocol::digest(serde_json::to_vec(&json!([id, v])).unwrap());
    let mut tx = transaction(&a).await?;
    if let Some(r) =
        sqlx::query("SELECT env,signature FROM asb_warm_leases WHERE project=$1 AND key=$2")
            .bind(&p)
            .bind(&k)
            .fetch_optional(&mut *tx)
            .await?
    {
        if r.get::<String, _>("signature") != sig {
            return Err(Problem::conflict());
        }
        let env: String = r.get("env");
        tx.commit().await?;
        return Ok((
            StatusCode::OK,
            data(environments::read(&a, &p, &env).await?),
        ));
    }
    let r=sqlx::query("SELECT w.*,t.spec,p.config,m.revision FROM asb_warm_configs w JOIN asb_templates t ON t.id=w.template_id JOIN asb_projects p ON p.id=w.project JOIN asb_managers m ON m.id=w.manager WHERE w.project=$1 AND w.id=$2 AND w.desired>0 AND p.enabled AND m.enabled AND m.heartbeat>now()-interval '30 seconds' FOR UPDATE OF w").bind(&p).bind(&id).fetch_one(&mut *tx).await?;
    let cfg: Value = r.get("config");
    let manager: String = r.get("manager");
    if !allowed(&cfg, &manager) {
        return Err(Problem::forbidden());
    }
    let spec: Value = r.get("spec");
    let sig_now = identity(&spec, &cfg, r.get("revision"));
    let env:Option<String>=sqlx::query_scalar("SELECT id FROM asb_env WHERE warm_config=$1 AND NOT warm_claimed AND state='running' AND expires>now()+interval '1 minute' AND warm_signature=$2 ORDER BY ready_at,id LIMIT 1 FOR UPDATE SKIP LOCKED").bind(&id).bind(sig_now).fetch_optional(&mut *tx).await?;
    let env = env.ok_or_else(|| {
        Problem::new(
            429,
            "WarmUnavailable",
            "No initialized warm instance is ready; retry or explicitly create a cold instance",
            "暂无已初始化的预热实例，请稍后重试或显式冷启动",
        )
    })?;
    sqlx::query("UPDATE asb_env SET warm_claimed=true,claimed_at=now(),name=$2,spec=jsonb_set(spec,'{metadata}',coalesce(spec->'metadata','{}')||$3),expires=now()+$4*interval '1 minute' WHERE id=$1").bind(&env).bind(name).bind(json!(metadata)).bind(r.get::<i64,_>("ttl_minutes")as f64).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO asb_warm_leases(project,key,signature,env)VALUES($1,$2,$3,$4)")
        .bind(&p)
        .bind(k)
        .bind(sig)
        .bind(&env)
        .execute(&mut *tx)
        .await?;
    crate::initialization::bind(&mut tx, &p, &env, &v, &h).await?;
    tx.commit().await?;
    Ok((
        StatusCode::OK,
        data(environments::read(&a, &p, &env).await?),
    ))
}
pub async fn maintain(a: &App) -> Api<()> {
    let mut tx = transaction(a).await?;
    let configs=sqlx::query("SELECT w.*,t.spec,p.config,p.enabled AND m.enabled AND m.heartbeat>now()-interval '30 seconds' AS valid,m.revision FROM asb_warm_configs w JOIN asb_templates t ON t.id=w.template_id JOIN asb_projects p ON p.id=w.project JOIN asb_managers m ON m.id=w.manager ORDER BY w.checked_at ASC NULLS FIRST,w.created LIMIT 32").fetch_all(&mut *tx).await?;
    for r in configs {
        let id: String = r.get("id");
        sqlx::query("UPDATE asb_warm_configs SET checked_at=now()WHERE id=$1")
            .bind(&id)
            .execute(&mut *tx)
            .await?;
        let p: String = r.get("project");
        let mut spec: Value = r.get("spec");
        let cfg: Value = r.get("config");
        let manager: String = r.get("manager");
        let valid = r.get::<Option<bool>, _>("valid").unwrap_or(false)
            && allowed(&cfg, &manager)
            && supported(&spec, &cfg);
        let desired = if valid { r.get::<i64, _>("desired") } else { 0 };
        let signature = identity(&spec, &cfg, r.get("revision"));
        let pending=sqlx::query("SELECT id,state,warm_signature,expires FROM asb_env WHERE warm_config=$1 AND NOT warm_claimed AND state<>'terminated' ORDER BY ready_at NULLS FIRST,id FOR UPDATE").bind(&id).fetch_all(&mut *tx).await?;
        let mut count = 0;
        for env in pending {
            let stale = env.get::<String, _>("warm_signature") != signature
                || env.get::<chrono::DateTime<chrono::Utc>, _>("expires")
                    < chrono::Utc::now() + chrono::Duration::minutes(1)
                || matches!(
                    env.get::<String, _>("state").as_str(),
                    "failed" | "draining"
                );
            if stale || count >= desired {
                environments::drain(&mut tx, &p, env.get("id"), true).await?;
            } else {
                count += 1;
            }
        }
        if count < desired {
            spec["manager_id"] = json!(manager);
            spec["ttl_minutes"] = json!(r.get::<i64, _>("ttl_minutes"));
            let key = format!("warm/{}", asb_protocol::new_id());
            match environments::allocate(
                &mut tx,
                &p,
                &key,
                &format!("warm-{}", r.get::<String, _>("name")),
                &spec,
                false,
                &[],
            )
            .await
            {
                Ok(env) => {
                    sqlx::query("UPDATE asb_env SET warm_config=$2,warm_claimed=false,warm_signature=$3,create_trace=$4 WHERE id=$1").bind(env).bind(&id).bind(&signature).bind(asb_protocol::trace(None).map_err(|_|Problem::bad())?).execute(&mut *tx).await?;
                    sqlx::query("UPDATE asb_warm_configs SET last_error=NULL WHERE id=$1")
                        .bind(&id)
                        .execute(&mut *tx)
                        .await?;
                }
                Err(e) => {
                    sqlx::query("UPDATE asb_warm_configs SET last_error=$2 WHERE id=$1")
                        .bind(&id)
                        .bind(json!({"code":e.code,"message":{"en":e.en,"zh":e.zh}}))
                        .execute(&mut *tx)
                        .await?;
                }
            }
        }
    }
    tx.commit().await?;
    Ok(())
}

pub async fn delete(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
) -> Api<Json<Value>> {
    scope(&a, &h, &p).await?;
    let mut tx = transaction(&a).await?;
    sqlx::query("SELECT id FROM asb_warm_configs WHERE project=$1 AND id=$2 FOR UPDATE")
        .bind(&p)
        .bind(&id)
        .fetch_one(&mut *tx)
        .await?;
    let envs: Vec<String> = sqlx::query_scalar(
        "SELECT id FROM asb_env WHERE warm_config=$1 AND NOT warm_claimed AND state<>'terminated'",
    )
    .bind(&id)
    .fetch_all(&mut *tx)
    .await?;
    for env in envs {
        environments::drain(&mut tx, &p, &env, true).await?;
    }
    sqlx::query("DELETE FROM asb_warm_configs WHERE id=$1")
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(data(json!({"deleted":true})))
}

fn supported(spec: &Value, cfg: &Value) -> bool {
    let runtime = spec["runtime"]
        .as_str()
        .or(cfg["default_runtime"].as_str())
        .unwrap_or("docker");
    spec.get("workspace_volume").is_none()
        && spec["mode"] != "attach"
        && environments::runtime_allowed(runtime, "create")
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn prewarm_never_infers_a_borrowed_host_or_reuses_a_persistent_volume() {
        assert!(!supported(&json!({}), &json!({"default_runtime":"ssh"})));
        assert!(!supported(
            &json!({"workspace_volume":{"id":"v"},"runtime":"docker"}),
            &Value::Null
        ));
        assert!(supported(&json!({"runtime":"docker"}), &Value::Null));
    }
}
