use crate::{base::*, dispatch::Identity};
use axum::{
    Extension, Json,
    extract::{Path, State},
};
use serde_json::{Value, json};
use sqlx::Row;
pub async fn store(
    State(a): State<App>,
    Path((manager, task)): Path<(String, String)>,
    Extension(peer): Extension<Identity>,
    Json(v): Json<Value>,
) -> Api<Json<Value>> {
    let r=sqlx::query("SELECT e.spec,e.id AS env,e.name,e.project,t.payload,t.generation,t.done FROM asb_tasks t JOIN asb_env e ON e.id=t.env JOIN asb_managers m ON m.id=t.manager WHERE t.manager=$1 AND t.id=$2 AND t.kind='snapshot' AND m.fingerprint=$3 AND m.revision=e.revision").bind(&manager).bind(&task).bind(&peer.0).fetch_one(&a.db).await?;
    let project: String = r.get("project");
    let env: String = r.get("env");
    let spec: Value = r.get("spec");
    if r.get::<bool, _>("done") {
        return Ok(data(json!({"id":task})));
    }
    if r.get::<i64, _>("generation") != v["generation"].as_i64().unwrap_or(-1) {
        return Err(Problem::conflict());
    }
    let files = v["files"]
        .as_array()
        .filter(|a| a.len() <= 2048)
        .ok_or_else(Problem::bad)?;
    let bytes = serde_json::to_vec(files).unwrap();
    let hash = asb_protocol::digest(&bytes);
    let mut seen = std::collections::BTreeSet::new();
    use base64::Engine;
    for file in files {
        asb_protocol::file_mode(file.get("mode")).map_err(|_| Problem::bad())?;
        let path = str_at(file, "path")?;
        if !asb_protocol::relative_path(path) || !seen.insert(path) {
            return Err(Problem::bad());
        }
        let blob = base64::engine::general_purpose::STANDARD
            .decode(
                str_at(file, "base64")
                    .or_else(|e| if file["base64"] == "" { Ok("") } else { Err(e) })?,
            )
            .map_err(|_| Problem::bad())?;
        if asb_protocol::digest(blob) != file["sha256"] {
            return Err(Problem::conflict());
        }
    }
    let key = format!("sources/{project}/{task}");
    a.objects.put(&key, bytes).await.map_err(|_| {
        Problem::new(
            503,
            "UploadPending",
            "Snapshot upload pending",
            "快照待上传",
        )
    })?;
    let mut tx = transaction(&a).await?;
    let current = sqlx::query("SELECT done,generation FROM asb_tasks WHERE id=$1 FOR UPDATE")
        .bind(&task)
        .fetch_one(&mut *tx)
        .await?;
    if current.get::<bool, _>("done") {
        return Ok(data(json!({"id":task})));
    }
    if current.get::<i64, _>("generation") != r.get::<i64, _>("generation") {
        return Err(Problem::conflict());
    }
    let session: Option<String> = sqlx::query_scalar(
        "SELECT session FROM asb_ops WHERE env=$1 ORDER BY created DESC LIMIT 1",
    )
    .bind(&env)
    .fetch_optional(&mut *tx)
    .await?;
    let payload: Value = r.get("payload");
    let session = payload["session_id"]
        .as_str()
        .map(str::to_owned)
        .or(session)
        .unwrap_or_else(|| task.clone());
    crate::retention::prepare(&mut tx, &project, &session).await?;
    touch(&mut tx, &project, &session, None).await?;
    sqlx::query("INSERT INTO asb_sources(id,project,session,manifest) VALUES($1,$2,$3,$4)").bind(&task).bind(&project).bind(&session)
        .bind(json!({"source_id":task,"project_id":project,"session_id":session,"tree_sha256":hash,"file_count":files.len(),"object_key":key})).execute(&mut *tx).await?;
    sqlx::query("SELECT id FROM asb_projects WHERE id=$1 FOR UPDATE")
        .bind(&project)
        .fetch_one(&mut *tx)
        .await?;
    let name = payload["name"].as_str().unwrap_or(r.get("name"));
    let mut clone = spec;
    for key in [
        "capacity_key",
        "workspace_key",
        "verified_node_ids",
        "workspace_volume",
        "volume_binding",
        "initialization",
    ] {
        clone.as_object_mut().unwrap().remove(key);
    }
    clone["workspace_source"] = json!({"kind":"worktree","source_id":task});
    sqlx::query("INSERT INTO asb_templates(id,project,name,version,kind,spec) SELECT $1,$2,$3,coalesce(max(version),0)+1,'snapshot',$4 FROM asb_templates WHERE project=$2 AND name=$3")
        .bind(&task).bind(&project).bind(name).bind(clone).execute(&mut *tx).await?;
    sqlx::query("UPDATE asb_tasks SET done=true,completed_at=now(),result=jsonb_build_object('state','snapshot','template_id',id) WHERE id=$1")
        .bind(&task)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE asb_env SET state='running' WHERE id=$1 AND state='updating'")
        .bind(&env)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(data(json!({"id":task})))
}
