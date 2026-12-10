use crate::base::*;
use asb_protocol::{digest, new_id, valid_metadata};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use serde_json::{Value, json};
use sqlx::Row;
use std::collections::BTreeMap;
pub fn origin(spec: &Value) -> &'static str {
    if spec["mode"] == "attach" {
        "attached"
    } else {
        "created"
    }
}
pub fn runtime_allowed(runtime: &str, mode: &str) -> bool {
    match mode {
        "attach" => matches!(runtime, "ssh" | "local"),
        "create" => matches!(
            runtime,
            "docker" | "kubernetes" | "gvisor" | "kata" | "windows" | "firecracker"
        ),
        _ => false,
    }
}
pub async fn allocate(
    tx: &mut Tx<'_>,
    p: &str,
    key: &str,
    name: &str,
    target: &Value,
    once: bool,
    requirements: &[String],
) -> Api<String> {
    asb_protocol::validate_target(target).map_err(|_| Problem::bad())?;
    let sig = digest(serde_json::to_vec(&json!([name, target, once, requirements])).unwrap());
    if let Some(row) = sqlx::query("SELECT id,signature FROM asb_env WHERE project=$1 AND key=$2")
        .bind(p)
        .bind(key)
        .fetch_optional(&mut **tx)
        .await?
    {
        return if row.get::<String, _>("signature") == sig {
            Ok(row.get("id"))
        } else {
            Err(Problem::conflict())
        };
    }
    let cfg: Value = sqlx::query_scalar("SELECT config FROM asb_projects WHERE id=$1 AND enabled")
        .bind(p)
        .fetch_one(&mut **tx)
        .await?;
    let mut spec = target.clone();
    if !spec.is_object() {
        return Err(Problem::bad());
    }
    let mut template_resources = Value::Null;
    if spec["artifact"]["kind"] == "template" {
        let template: Value =
            sqlx::query_scalar("SELECT spec FROM asb_templates WHERE project=$1 AND id=$2")
                .bind(p)
                .bind(str_at(&spec["artifact"], "ref")?)
                .fetch_one(&mut **tx)
                .await?;
        template_resources = template["resources"].clone();
        let fields = spec.as_object_mut().unwrap();
        fields.remove("artifact");
        for (k, v) in template.as_object().ok_or_else(Problem::bad)? {
            fields.entry(k.clone()).or_insert(v.clone());
        }
    }
    if spec.get("envs").is_none() {
        spec["envs"] = cfg.get("envs").cloned().unwrap_or(json!({}));
    }
    let envs = serde_json::from_value(spec["envs"].clone()).map_err(|_| Problem::bad())?;
    if !asb_protocol::valid_envs(&envs) {
        return Err(Problem::bad());
    }
    let runtime = spec["runtime"]
        .as_str()
        .or(cfg["default_runtime"].as_str())
        .unwrap_or("docker")
        .to_owned();
    let mode = match spec.get("mode") {
        Some(_) => str_at(&spec, "mode")?.to_owned(),
        None => if matches!(runtime.as_str(), "local" | "ssh") {
            "attach"
        } else {
            "create"
        }
        .to_owned(),
    };
    spec["mode"] = json!(mode);
    if let Some(src) = spec.get("workspace_source") {
        match src["kind"].as_str() {
            Some("inPlace") if mode == "attach" => {
                str_at(src, "directory")?;
            }
            Some("worktree" | "git") => {
                let sid = str_at(src, "source_id")?;
                let ok:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM asb_sources r JOIN asb_sessions s ON(s.project,s.id)=(r.project,r.session) WHERE r.id=$1 AND r.project=$2 AND NOT(r.manifest ? 'delivery') AND (s.touched+interval '7 days'>now() OR asb_session_active(s.project,s.id)))").bind(sid).bind(p).fetch_one(&mut **tx).await?;
                if !ok {
                    return Err(Problem::missing());
                }
            }
            _ => return Err(Problem::bad()),
        }
    }
    if !runtime_allowed(&runtime, &mode) {
        return Err(Problem::bad());
    }
    let manager = spec["manager_id"]
        .as_str()
        .or(cfg["default_manager_id"].as_str())
        .ok_or_else(Problem::bad)?
        .to_owned();
    if !allowed(&cfg, &manager) {
        return Err(Problem::forbidden());
    }
    let row=sqlx::query("SELECT m.*,coalesce(heartbeat>now()-interval '30 seconds',false) AS online FROM asb_managers m WHERE id=$1").bind(&manager).fetch_one(&mut **tx).await?;
    let report: Value = row.get("report");
    if !row.get::<bool, _>("enabled") || !row.get::<bool, _>("online") {
        return Err(Problem::new(
            503,
            "ManagerOffline",
            "Selected manager is offline",
            "所选管理器离线",
        ));
    }
    if !report["runtimes"]
        .as_array()
        .is_some_and(|v| v.iter().any(|x| x == &runtime))
        || requirements.iter().any(|k| !has(&report, k))
    {
        return Err(Problem::unsupported());
    }
    if matches!(runtime.as_str(), "gvisor" | "kata") && row.get::<String, _>("kind") == "kubernetes"
    {
        let nodes: Vec<Value> = report["nodes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|n| {
                n["schedulable"] != false
                    && n["verified_runtimes"]
                        .as_array()
                        .is_some_and(|rs| rs.iter().any(|r| r == &runtime))
            })
            .filter_map(|n| n["id"].as_str().map(|id| json!(id)))
            .collect();
        if nodes.is_empty() {
            return Err(Problem::unsupported());
        }
        spec["verified_node_ids"] = json!(nodes);
    }
    if let Some(node) = spec["node_id"].as_str() {
        if !report["nodes"].as_array().is_some_and(|nodes| {
            nodes
                .iter()
                .any(|n| n["id"] == node && n["schedulable"] != false)
        }) || spec["verified_node_ids"]
            .as_array()
            .is_some_and(|nodes| !nodes.iter().any(|n| n == node))
        {
            return Err(Problem::unsupported());
        }
    }
    let meta: BTreeMap<String, String> =
        serde_json::from_value(spec.get("metadata").cloned().unwrap_or(json!({})))
            .map_err(|_| Problem::bad())?;
    if !valid_metadata(&meta) {
        return Err(Problem::bad());
    }
    spec["runtime"] = json!(runtime);
    spec["manager_id"] = json!(manager);
    spec["metadata"] = json!(meta);
    spec["network"] = asb_protocol::network::intersection(&cfg["network"], &spec["network"])
        .map_err(|_| Problem::bad())?;
    match spec["network"]["mode"].as_str() {
        Some("inherit") => {}
        Some("deny") if has(&report, "network_deny") => {}
        Some("allowlist") if has(&report, "network_allowlist") => {}
        _ => return Err(Problem::unsupported()),
    }
    asb_protocol::runtime::validate(&spec).map_err(|_| Problem::bad())?;
    if spec.get("initialization").is_some()
        && crate::initialization::slots(tx, p, "").await? >= cfg["parallel"].as_i64().unwrap_or(8)
    {
        return Err(Problem::new(
            429,
            "ConcurrencyLimit",
            "Project concurrency exhausted by commands or initialization",
            "命令或初始化已用完项目并发",
        ));
    }
    if spec.get("initialization").is_some() && !has(&report, "initialization") {
        return Err(Problem::unsupported());
    }
    if mode == "attach" && runtime == "ssh" {
        for field in ["host", "credential_ref", "trust_ref"] {
            if spec.get(field).is_none() {
                spec[field] = cfg["ssh"][field].clone();
            }
            str_at(&spec, field)?;
        }
    }
    if mode == "create" {
        if spec["artifact"].is_null() {
            spec["artifact"] = json!({"kind":"image","ref":cfg["image"].as_str().unwrap_or("debian:bookworm-slim")});
        }
        let image = str_at(&spec["artifact"], "ref")?;
        if image.starts_with('-') || image.contains(char::is_whitespace) {
            return Err(Problem::bad());
        }
    }
    let ttl = spec["ttl_minutes"]
        .as_i64()
        .or(cfg["ttl_minutes"].as_i64())
        .unwrap_or(30);
    if !(1..=1440).contains(&ttl) {
        return Err(Problem::bad());
    }
    let size = if mode == "attach" {
        json!({"cpu":0,"memory_gib":0,"disk_gib":0})
    } else {
        merge_resources(&cfg["resources"], &template_resources, &spec["resources"])?
    };
    for k in ["cpu", "memory_gib", "disk_gib"] {
        let wanted = size[k]
            .as_f64()
            .filter(|n| n.is_finite() && *n >= 0. && (mode == "attach" || *n > 0.))
            .ok_or_else(Problem::bad)?;
        if mode == "create" {
            let totals=sqlx::query("SELECT coalesce(sum((spec->'resources'->>$1)::float8) FILTER (WHERE project=$2),0)::float8 p, coalesce(sum((spec->'resources'->>$1)::float8) FILTER (WHERE spec->>'capacity_key'=$3),0)::float8 n FROM asb_env WHERE state NOT IN('terminated','failed')")
                .bind(k).bind(p).bind(report["capacity_key"].as_str().unwrap_or(&manager)).fetch_one(&mut **tx).await?;
            if wanted + totals.get::<f64, _>("p") > cfg["quota"][k].as_f64().unwrap_or(f64::MAX)
                || wanted + totals.get::<f64, _>("n") > report["capacity"][k].as_f64().unwrap_or(0.)
            {
                return Err(Problem::new(
                    429,
                    "CapacityExceeded",
                    "Insufficient project or manager capacity",
                    "项目配额或管理器可用容量不足",
                ));
            }
        }
    }
    if spec.get("workspace_volume").is_some() && !has(&report, "persistent_volumes") {
        return Err(Problem::unsupported());
    }
    crate::volumes::mount(tx, p, &manager, row.get("revision"), "", &mut spec).await?;
    spec["resources"] = size;
    spec["capacity_key"] = report
        .get("capacity_key")
        .cloned()
        .unwrap_or(json!(manager));
    let id = new_id();
    spec["workspace_key"] = if spec["workspace_source"]["kind"] == "inPlace" {
        json!(digest(
            serde_json::to_vec(&json!([
                manager,
                spec["host"],
                spec["workspace_source"]["directory"]
            ]))
            .unwrap()
        ))
    } else {
        json!(id)
    };
    sqlx::query("INSERT INTO asb_env(id,project,manager,revision,spec,name,key,signature,state,one_shot,expires) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'provisioning',$9,now()+$10*interval '1 minute')")
        .bind(&id).bind(p).bind(&manager).bind(row.get::<i64,_>("revision")).bind(&spec).bind(name).bind(key).bind(sig).bind(once).bind(ttl as f64).execute(&mut **tx).await?;
    crate::volumes::record_mount(tx, &id, &spec).await?;
    task(
        tx,
        &format!("create/{id}"),
        &id,
        None,
        &manager,
        "create",
        json!({}),
    )
    .await?;
    Ok(id)
}
pub fn project_env(r: &sqlx::postgres::PgRow) -> Value {
    let spec: Value = r.get("spec");
    let state: String = r.get("state");
    let native: Option<String> = r.get("native");
    let mut public = json!({"sandbox_id":r.get::<String,_>("id"),"name":r.get::<String,_>("name"),"project_id":r.get::<String,_>("project"),"manager_id":r.get::<String,_>("manager"),
        "node_id":r.get::<Option<String>,_>("node"),"origin":origin(&spec),"runtime":spec["runtime"],"backend_instance_id":native,"state":state,"expires_at":r.get::<chrono::DateTime<chrono::Utc>,_>("expires"),"metadata":spec["metadata"],"network":spec["network"],
        "object_created_at":r.get::<Option<chrono::DateTime<chrono::Utc>>,_>("object_created_at"),"ready_at":r.get::<Option<chrono::DateTime<chrono::Utc>>,_>("ready_at"),"resources":spec["resources"],"release":r.get::<Option<chrono::DateTime<chrono::Utc>>,_>("release_request").map(|_|r.get::<Value,_>("release_info"))});
    public["initialization"] = crate::initialization::projected(r);
    public["create_session_id"] = json!(r.get::<Option<String>, _>("create_session"));
    if let Some(volume) = spec.get("workspace_volume") {
        public["workspace_volume"] = volume.clone();
    }
    if r.get::<Option<String>, _>("warm_config").is_some()
        || r.get::<Option<chrono::DateTime<chrono::Utc>>, _>("claimed_at")
            .is_some()
    {
        let config = r.get::<Option<String>, _>("warm_config");
        public["prewarm"] = json!({"config_id":config,"claimed":r.get::<bool,_>("warm_claimed"),"claimed_at":r.get::<Option<chrono::DateTime<chrono::Utc>>,_>("claimed_at")});
    }
    public["one_shot"] = json!(r.get::<bool, _>("one_shot"));
    if let Some(artifact) = spec.get("artifact") {
        public["artifact"] = artifact.clone();
    }
    if let Some(source) = spec.get("workspace_source") {
        public["workspace_source"] = source.clone();
    }
    if public["initialization"]["state"] == "failed" {
        public["failure"] = json!({"code":"InitializationFailed","message":{"en":"Workspace initialization failed; the original instance is being released","zh":"工作区初始化失败，正在释放原实例"},"cause":public["initialization"]["steps"].as_array().and_then(|v|v.last()).map(|v|v["receipt"].clone())});
    }
    if state == "failed" {
        let cause: Value = r.get("release_info");
        public["failure"] = json!({"code":"ProvisionRejected","message":{"zh":"后端拒绝创建或接入工作区","en":"The selected backend rejected the workspace request"},"cause":cause["message"]});
    }
    public
}
pub async fn create(
    State(a): State<App>,
    Path(p): Path<String>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Api<(StatusCode, Json<Value>)> {
    scope(&a, &h, &p).await?;
    let mut tx = transaction(&a).await?;
    let req: Vec<String> =
        serde_json::from_value(v.get("required_evidence").cloned().unwrap_or(json!([])))
            .map_err(|_| Problem::bad())?;
    let id = allocate(
        &mut tx,
        &p,
        &key(&h)?,
        str_at(&v, "name")?,
        &v["environment"],
        false,
        &req,
    )
    .await?;
    crate::initialization::bind(&mut tx, &p, &id, &v, &h).await?;
    tx.commit().await?;
    Ok((StatusCode::ACCEPTED, data(read(&a, &p, &id).await?)))
}
pub async fn read(a: &App, p: &str, id: &str) -> Api<Value> {
    let row =
        sqlx::query("SELECT * FROM asb_env WHERE project=$1 AND id=$2 AND NOT history_hidden")
            .bind(p)
            .bind(id)
            .fetch_one(&a.db)
            .await?;
    Ok(project_env(&row))
}
pub async fn get(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
) -> Api<Json<Value>> {
    scope(&a, &h, &p).await?;
    Ok(data(read(&a, &p, &id).await?))
}
pub async fn list(
    State(a): State<App>,
    Path(p): Path<String>,
    h: HeaderMap,
    Query(q): Query<BTreeMap<String, String>>,
) -> Api<Json<Value>> {
    scope(&a, &h, &p).await?;
    let (items, next) = crate::pages::envs(&a, &p, &q).await?;
    Ok(data(json!({"items":items,"next_cursor":next})))
}
pub async fn metadata(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Api<Json<Value>> {
    scope(&a, &h, &p).await?;
    let mut tx = transaction(&a).await?;
    let mut spec: Value = sqlx::query_scalar(
        "SELECT spec FROM asb_env WHERE project=$1 AND id=$2 AND state='running'",
    )
    .bind(&p)
    .bind(&id)
    .fetch_one(&mut *tx)
    .await?;
    let patch = v.as_object().ok_or_else(Problem::bad)?;
    let map = spec["metadata"].as_object_mut().ok_or_else(Problem::bad)?;
    for (k, v) in patch {
        if k.starts_with("agentsandbox.io/") {
            return Err(Problem::bad());
        }
        if v.is_null() {
            map.remove(k);
        } else if v.is_string() {
            map.insert(k.clone(), v.clone());
        } else {
            return Err(Problem::bad());
        }
    }
    if !valid_metadata(
        &serde_json::from_value(spec["metadata"].clone()).map_err(|_| Problem::bad())?,
    ) {
        return Err(Problem::bad());
    }
    sqlx::query("UPDATE asb_env SET spec=$2 WHERE id=$1")
        .bind(&id)
        .bind(&spec)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(data(read(&a, &p, &id).await?))
}
pub async fn drain(tx: &mut Tx<'_>, p: &str, id: &str, explicit: bool) -> Api<Value> {
    let row = sqlx::query(
        "SELECT * FROM asb_env WHERE id=$1 AND project=$2 AND NOT history_hidden FOR UPDATE",
    )
    .bind(id)
    .bind(p)
    .fetch_one(&mut **tx)
    .await?;
    let manager: String = row.get("manager");
    let spec: Value = row.get("spec");
    let mut info: Value = row.get("release_info");
    if row.get::<String, _>("state") == "terminated" {
        return Ok(info);
    }
    if row.get::<String, _>("state") == "failed" && row.get::<Option<String>, _>("native").is_none()
    {
        let at = asb_protocol::now();
        let receipt = json!({"project_id":p,"sandbox_id":id,"action":if origin(&spec)=="attached"{"detach"}else{"delete"},"state":"confirmed","requested_at":at,"confirmed_at":at,"affected_operations":[],"cancelled_queue":[],"pending_operations":[],"command_stop_confirmed":true,"reason":null});
        sqlx::query("UPDATE asb_env SET state='terminated',release_info=$2,release_request=now(),released=now() WHERE id=$1").bind(id).bind(&receipt).execute(&mut **tx).await?;
        return Ok(receipt);
    }
    let cancelled:Vec<String>=sqlx::query_scalar("SELECT id FROM asb_ops o WHERE o.env=$1 AND (o.state='waiting' OR o.state='provisioning' AND EXISTS(SELECT 1 FROM asb_tasks t WHERE t.op=o.id AND t.kind='run' AND t.generation=0))").bind(id).fetch_all(&mut **tx).await?;
    for op in &cancelled {
        crate::queue::finish(tx, op, "queue_cancelled", "workspace_draining").await?;
    }
    crate::lifecycle::cancel_unclaimed(tx, id).await?;
    let lifecycle_pending = crate::lifecycle::pending(tx, id).await?;
    let pending:Vec<String>=sqlx::query_scalar("SELECT id FROM asb_ops WHERE env=$1 AND state IN ('running','provisioning','unknown') ORDER BY created").bind(id).fetch_all(&mut **tx).await?;
    if info.get("requested_at").is_none() {
        info = json!({"project_id":p,"sandbox_id":id,"action":if origin(&spec)=="attached"{"detach"}else{"delete"},"state":"pending","requested_at":asb_protocol::now(),"confirmed_at":null,"affected_operations":pending,"pending_operations":pending,"cancelled_queue":cancelled,"command_stop_confirmed":false,"reason":"commands_pending"});
        sqlx::query(
            "UPDATE asb_env SET state='draining',release_request=now(),release_info=$2 WHERE id=$1",
        )
        .bind(id)
        .bind(&info)
        .execute(&mut **tx)
        .await?;
    }
    let stop:Vec<String>=sqlx::query_scalar("UPDATE asb_ops SET cancel='requested',stop_reason=coalesce(stop_reason,$3) WHERE env=$1 AND state IN ('provisioning','running','unknown') AND (background OR $2 OR request->'call'->>'type'='shell.run') AND cancel='none' RETURNING id")
        .bind(id).bind(explicit).bind(if explicit{"operator"}else{"workspace_ttl"}).fetch_all(&mut **tx).await?;
    for op in stop {
        task(
            tx,
            &format!("stop/{op}"),
            id,
            Some(&op),
            &manager,
            "stop",
            json!({}),
        )
        .await?;
    }
    let online:bool=sqlx::query_scalar("SELECT coalesce(heartbeat>now()-interval '30 seconds',false) FROM asb_managers WHERE id=$1").bind(&manager).fetch_one(&mut **tx).await?;
    info["pending_operations"] = json!(pending);
    info["reason"] = if !online {
        json!("backend_unavailable")
    } else if !pending.is_empty() {
        json!("commands_pending")
    } else if lifecycle_pending {
        json!("lifecycle_pending")
    } else {
        Value::Null
    };
    sqlx::query("UPDATE asb_env SET release_info=$2 WHERE id=$1")
        .bind(id)
        .bind(&info)
        .execute(&mut **tx)
        .await?;
    if pending.is_empty() && !lifecycle_pending && row.get::<Option<String>, _>("native").is_some()
    {
        task(
            tx,
            &format!("release/{id}"),
            id,
            None,
            &manager,
            "release",
            json!({}),
        )
        .await?;
    }
    Ok(info)
}
pub async fn release(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
) -> Api<(StatusCode, Json<Value>)> {
    scope(&a, &h, &p).await?;
    let mut tx = transaction(&a).await?;
    let v = drain(&mut tx, &p, &id, true).await?;
    tx.commit().await?;
    Ok((
        if v["state"] == "confirmed" {
            StatusCode::OK
        } else {
            StatusCode::ACCEPTED
        },
        data(v),
    ))
}

fn merge_resources(project: &Value, template: &Value, requested: &Value) -> Api<Value> {
    let mut result = json!({"cpu":1,"memory_gib":1,"disk_gib":1});
    for source in [project, template, requested] {
        if source.is_null() {
            continue;
        }
        let values = source.as_object().ok_or_else(Problem::bad)?;
        for key in ["cpu", "memory_gib", "disk_gib"] {
            if let Some(v) = values.get(key) {
                result[key] = v.clone();
            }
        }
    }
    Ok(result)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn per_field_resources_preserve_project_and_template_defaults() {
        let project = json!({"cpu":4,"memory_gib":8,"disk_gib":64});
        assert_eq!(
            merge_resources(&project, &Value::Null, &json!({"cpu":2}))
                .ok()
                .unwrap(),
            json!({"cpu":2,"memory_gib":8,"disk_gib":64})
        );
        assert_eq!(
            merge_resources(&project, &json!({"memory_gib":16}), &json!({"cpu":3}))
                .ok()
                .unwrap(),
            json!({"cpu":3,"memory_gib":16,"disk_gib":64})
        );
    }
}
