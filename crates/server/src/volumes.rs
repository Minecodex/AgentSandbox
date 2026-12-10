use crate::{base::*, dispatch::Identity};
use asb_protocol::runtime::VolumeTask;
use axum::{
    Extension, Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use serde_json::{Value, json};
use sqlx::Row;
use std::collections::BTreeMap;
pub async fn list(
    State(a): State<App>,
    Path(p): Path<String>,
    h: HeaderMap,
    Query(q): Query<BTreeMap<String, String>>,
) -> Api<Json<Value>> {
    scope(&a, &h, &p).await?;
    let page = crate::pages::Page::parse(&q)?;
    let mut rows:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(v)-'signature'-'key'-'leased_until'||jsonb_build_object('in_use',EXISTS(SELECT 1 FROM asb_volume_mounts x JOIN asb_env e ON e.id=x.env WHERE x.volume=v.id AND e.state<>'terminated' AND NOT(e.state='failed' AND e.native IS NULL))) FROM asb_volumes v WHERE v.project=$1 AND($2='' OR(v.created,v.id)<(SELECT created,id FROM asb_volumes WHERE id=$2 AND project=$1))ORDER BY v.created DESC,v.id DESC LIMIT $3").bind(p).bind(&page.cursor).bind(page.limit+1).fetch_all(&a.db).await?;
    let next = if rows.len() > page.limit as usize {
        rows.pop();
        rows.last().map(|v| v["id"].clone())
    } else {
        None
    };
    Ok(data(json!({"items":rows,"next_cursor":next})))
}
pub async fn get(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
) -> Api<Json<Value>> {
    scope(&a, &h, &p).await?;
    Ok(data(read(&a, &p, &id).await?))
}
async fn read(a: &App, p: &str, id: &str) -> Api<Value> {
    Ok(sqlx::query_scalar("SELECT to_jsonb(v)-'signature'-'key'-'leased_until'||jsonb_build_object('in_use',EXISTS(SELECT 1 FROM asb_volume_mounts x JOIN asb_env e ON e.id=x.env WHERE x.volume=v.id AND e.state<>'terminated' AND NOT(e.state='failed' AND e.native IS NULL))) FROM asb_volumes v WHERE v.project=$1 AND v.id=$2").bind(p).bind(id).fetch_one(&a.db).await?)
}
pub async fn create(
    State(a): State<App>,
    Path(p): Path<String>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Api<(StatusCode, Json<Value>)> {
    scope(&a, &h, &p).await?;
    let name = str_at(&v, "name")?;
    if name.is_empty() || name.len() > 160 {
        return Err(Problem::bad());
    }
    let manager = str_at(&v, "manager_id")?;
    let size = v["capacity_gib"]
        .as_f64()
        .filter(|n| n.is_finite() && *n > 0. && *n <= 1048576.)
        .ok_or_else(Problem::bad)?;
    let key = key(&h)?;
    let sig = asb_protocol::digest(serde_json::to_vec(&v).unwrap());
    let mut tx = transaction(&a).await?;
    if let Some(r) = sqlx::query("SELECT id,signature FROM asb_volumes WHERE project=$1 AND key=$2")
        .bind(&p)
        .bind(&key)
        .fetch_optional(&mut *tx)
        .await?
    {
        if r.get::<String, _>("signature") != sig {
            return Err(Problem::conflict());
        }
        let id: String = r.get("id");
        tx.commit().await?;
        return Ok((StatusCode::ACCEPTED, data(read(&a, &p, &id).await?)));
    }
    let r=sqlx::query("SELECT p.config,m.revision,m.kind,m.enabled AND p.enabled AND m.heartbeat>now()-interval '30 seconds' AS online,m.report FROM asb_projects p CROSS JOIN asb_managers m WHERE p.id=$1 AND m.id=$2").bind(&p).bind(manager).fetch_one(&mut *tx).await?;
    let cfg: Value = r.get("config");
    if !allowed(&cfg, manager) || !r.get::<Option<bool>, _>("online").unwrap_or(false) {
        return Err(Problem::forbidden());
    }
    if !has(&r.get("report"), "persistent_volumes") {
        return Err(Problem::unsupported());
    }
    let used:f64=sqlx::query_scalar("SELECT coalesce(sum(capacity_gib),0)::float8 FROM asb_volumes WHERE project=$1 AND state<>'deleted'").bind(&p).fetch_one(&mut *tx).await?;
    if used + size > cfg["persistent_storage_gib"].as_f64().unwrap_or(100.) {
        return Err(Problem::new(
            429,
            "VolumeQuotaExceeded",
            "Persistent storage quota exhausted",
            "持久存储配额不足",
        ));
    }
    let id = asb_protocol::new_id();
    sqlx::query("INSERT INTO asb_volumes(id,project,manager,revision,name,capacity_gib,kind,key,signature)VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)").bind(&id).bind(&p).bind(manager).bind(r.get::<i64,_>("revision")).bind(name).bind(size).bind(r.get::<String,_>("kind")).bind(key).bind(sig).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok((StatusCode::ACCEPTED, data(read(&a, &p, &id).await?)))
}
pub async fn delete(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
) -> Api<(StatusCode, Json<Value>)> {
    scope(&a, &h, &p).await?;
    let mut tx = transaction(&a).await?;
    sqlx::query("SELECT id FROM asb_volumes WHERE project=$1 AND id=$2 FOR UPDATE")
        .bind(&p)
        .bind(&id)
        .fetch_one(&mut *tx)
        .await?;
    let used:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM asb_volume_mounts x JOIN asb_env e ON e.id=x.env WHERE x.volume=$1 AND e.state<>'terminated' AND NOT(e.state='failed' AND e.native IS NULL))").bind(&id).fetch_one(&mut *tx).await?;
    if used {
        return Err(Problem::new(
            409,
            "VolumeInUse",
            "Release the original environment before deleting its volume",
            "请先确认释放原环境，再删除持久卷",
        ));
    }
    sqlx::query("UPDATE asb_volumes SET state='deleting',due=now(),leased_until=NULL,last_error=NULL WHERE id=$1 AND state NOT IN('deleted','deleting')").bind(&id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok((StatusCode::ACCEPTED, data(read(&a, &p, &id).await?)))
}
pub async fn mount(
    tx: &mut Tx<'_>,
    p: &str,
    manager: &str,
    revision: i64,
    env: &str,
    spec: &mut Value,
) -> Api<()> {
    let Some(v) = spec.get("workspace_volume") else {
        return Ok(());
    };
    let mount: asb_protocol::runtime::WorkspaceVolume =
        serde_json::from_value(v.clone()).map_err(|_| Problem::bad())?;
    let r=sqlx::query("SELECT * FROM asb_volumes WHERE id=$1 AND project=$2 AND manager=$3 AND revision=$4 AND state='ready' FOR UPDATE").bind(&mount.id).bind(p).bind(manager).bind(revision).fetch_one(&mut **tx).await?;
    let busy:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM asb_volume_mounts x JOIN asb_env e ON e.id=x.env WHERE x.volume=$1 AND e.state<>'terminated' AND NOT(e.state='failed' AND e.native IS NULL))").bind(&mount.id).fetch_one(&mut **tx).await?;
    if busy {
        return Err(Problem::new(
            409,
            "VolumeInUse",
            "Workspace volume is already leased",
            "工作区持久卷已被其他实例租用",
        ));
    }
    spec["volume_binding"] = json!({"id":mount.id,"native":r.get::<String,_>("native"),"native_uid":r.get::<String,_>("native_uid"),"read_only":mount.read_only});
    // The environment row is inserted by the caller before the FK-bearing lease.
    let _ = env;
    Ok(())
}
pub async fn record_mount(tx: &mut Tx<'_>, env: &str, spec: &Value) -> Api<()> {
    if let Some(id) = spec["volume_binding"]["id"].as_str() {
        sqlx::query("INSERT INTO asb_volume_mounts(volume,env,read_only)VALUES($1,$2,$3)")
            .bind(id)
            .bind(env)
            .bind(spec["volume_binding"]["read_only"] == true)
            .execute(&mut **tx)
            .await?;
    }
    Ok(())
}
pub async fn poll(
    State(a): State<App>,
    Path(m): Path<String>,
    Extension(identity): Extension<Identity>,
) -> Api<Json<Value>> {
    let mut tx = transaction(&a).await?;
    let revision: i64 = sqlx::query_scalar(
        "SELECT revision FROM asb_managers WHERE id=$1 AND fingerprint=$2 AND enabled",
    )
    .bind(&m)
    .bind(&identity.0)
    .fetch_one(&mut *tx)
    .await?;
    let row=sqlx::query("UPDATE asb_volumes v SET generation=v.generation+1,leased_until=now()+interval '90 seconds' WHERE id=(SELECT id FROM asb_volumes WHERE manager=$1 AND revision=$2 AND state IN('creating','deleting') AND due<=now()AND(leased_until IS NULL OR leased_until<now())ORDER BY created LIMIT 1 FOR UPDATE SKIP LOCKED)RETURNING *").bind(&m).bind(revision).fetch_optional(&mut *tx).await?;
    let task = row.map(|r| VolumeTask {
        id: r.get("id"),
        project: r.get("project"),
        manager: m,
        revision,
        generation: r.get("generation"),
        action: if r.get::<String, _>("state") == "creating" {
            "create"
        } else {
            "delete"
        }
        .into(),
        capacity_gib: r.get("capacity_gib"),
        native: r.get("native"),
        native_uid: r.get("native_uid"),
    });
    tx.commit().await?;
    Ok(data(json!({"task":task})))
}
pub async fn ack(
    State(a): State<App>,
    Path((m, id)): Path<(String, String)>,
    Extension(identity): Extension<Identity>,
    Json(v): Json<Value>,
) -> Api<Json<Value>> {
    let mut tx = transaction(&a).await?;
    let r=sqlx::query("SELECT v.* FROM asb_volumes v JOIN asb_managers m ON m.id=v.manager AND m.revision=v.revision WHERE v.id=$1 AND m.id=$2 AND m.fingerprint=$3 FOR UPDATE OF v").bind(id).bind(m).bind(identity.0).fetch_one(&mut *tx).await?;
    if v["generation"].as_i64() != Some(r.get("generation")) {
        return Err(Problem::conflict());
    }
    let result = &v["result"];
    let state = r.get::<String, _>("state");
    let success = (state == "creating" && result["state"] == "ready")
        || (state == "deleting" && result["state"] == "deleted");
    if success {
        sqlx::query("UPDATE asb_volumes SET state=$2,native=coalesce($3,native),native_uid=coalesce($4,native_uid),leased_until=NULL,last_error=NULL WHERE id=$1").bind(r.get::<String,_>("id")).bind(result["state"].as_str()).bind(result["native"].as_str()).bind(result["native_uid"].as_str()).execute(&mut *tx).await?;
    } else {
        sqlx::query("UPDATE asb_volumes SET leased_until=NULL,due=now()+interval '3 seconds',last_error=$2 WHERE id=$1").bind(r.get::<String,_>("id")).bind(json!({"code":"NativeVolumePending","message":{"en":"Native storage operation is pending; check manager storage configuration","zh":"原生存储操作尚未确认，请检查管理器存储配置"}})).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(data(json!({"ack":true})))
}

pub fn same_connection(a: &Value, b: &Value) -> bool {
    fn identity(v: &Value) -> Value {
        let mut v = v.clone();
        if let Some(map) = v.as_object_mut() {
            for key in [
                "guest_image",
                "probe_image",
                "node_stats_proxy",
                "node_stats_concurrency",
            ] {
                map.remove(key);
            }
        }
        v
    }
    identity(a) == identity(b)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn guest_upgrade_preserves_original_volumes_but_endpoint_changes_are_fenced() {
        assert!(same_connection(
            &json!({"endpoint":"https://engine","guest_image":"v1"}),
            &json!({"endpoint":"https://engine","guest_image":"v2","node_stats_proxy":true})
        ));
        assert!(!same_connection(
            &json!({"namespace":"a"}),
            &json!({"namespace":"b"})
        ));
        assert!(!same_connection(
            &json!({"endpoint":"https://a"}),
            &json!({"endpoint":"https://b"})
        ));
    }
}
