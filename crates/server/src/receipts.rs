use crate::{
    base::*,
    dispatch::{self, Identity},
};
use axum::{
    Extension, Json,
    extract::{Path, State},
    http::StatusCode,
};
use serde_json::{Value, json};
use sqlx::Row;
pub async fn put(
    State(a): State<App>,
    Path((attempt, rid)): Path<(String, String)>,
    Extension(peer): Extension<Identity>,
    Json(v): Json<Value>,
) -> Api<StatusCode> {
    ident(&rid)?;
    if v["attempt_id"] != attempt {
        return Err(Problem::conflict());
    }
    let row=sqlx::query("SELECT o.id,o.state,o.result,o.project,o.env,o.native AS cmd,e.native,e.manager,e.revision FROM asb_ops o JOIN asb_env e ON e.id=o.env JOIN asb_managers m ON m.id=e.manager WHERE o.attempt=$1 AND m.fingerprint=$2 AND m.revision=e.revision").bind(&attempt).bind(&peer.0).fetch_one(&a.db).await?;
    let op: String = row.get("id");
    let env: String = row.get("env");
    let manager: String = row.get("manager");
    let kind = str_at(&v, "kind")?;
    if v["project_id"] != row.get::<String, _>("project")
        || v["operation_id"] != op
        || v["manager_id"] != manager
        || v["sandbox_id"] != env
    {
        return Err(Problem::conflict());
    }
    let hash = asb_protocol::digest(serde_json::to_vec(&v).unwrap());
    if let Some(prior) =
        sqlx::query_scalar::<_, String>("SELECT digest FROM asb_receipts WHERE op=$1 AND id=$2")
            .bind(&op)
            .bind(&rid)
            .fetch_optional(&a.db)
            .await?
    {
        return if prior == hash {
            Ok(StatusCode::NO_CONTENT)
        } else {
            Err(Problem::conflict())
        };
    }
    let native = row.get::<Option<String>, _>("native");
    if native.is_some()
        && v.get("backend_instance_id").is_some()
        && v["backend_instance_id"] != json!(native)
    {
        return Err(Problem::conflict());
    }
    let observed = str_at(&v, "occurred_at")?;
    if chrono::DateTime::parse_from_rfc3339(observed).is_err() {
        return Err(Problem::bad());
    }
    let (task, result) = match kind {
        "placement" | "guest_ready" => (
            format!("create/{env}"),
            json!({"state":if kind=="guest_ready"{"ready"}else{"allocated"},"native":v["backend_instance_id"],"node":v["node_id"],"object_created_at":if kind=="placement"{json!(observed)}else{Value::Null},"ready_at":if kind=="guest_ready"{json!(observed)}else{Value::Null}}),
        ),
        "command_registered" => (
            format!("run/{op}"),
            json!({"state":"running","id":v["backend_command_id"],"native":native,"started_at":observed}),
        ),
        "exit" => {
            let prior: Value = row.get::<Option<Value>, _>("result").unwrap_or(Value::Null);
            if prior["source"] == "policy" {
                let channel = v["ssh_channel_id"].as_str().ok_or_else(Problem::bad)?;
                if prior["ssh_channel_id"] != channel {
                    return Err(Problem::conflict());
                }
                let mut tx = transaction(&a).await?;
                sqlx::query("INSERT INTO asb_receipts(op,id,digest,body) VALUES($1,$2,$3,$4)")
                    .bind(&op)
                    .bind(rid)
                    .bind(hash)
                    .bind(&v)
                    .execute(&mut *tx)
                    .await?;
                sqlx::query("UPDATE asb_ops SET result=jsonb_set(result,'{late_receipt}',$2) WHERE id=$1 AND NOT(result ? 'late_receipt')").bind(&op).bind(&v).execute(&mut *tx).await?;
                tx.commit().await?;
                return Ok(StatusCode::NO_CONTENT);
            }
            if v["backend_command_id"] != json!(row.get::<Option<String>, _>("cmd")) {
                return Err(Problem::conflict());
            }
            let outcome = str_at(&v, "outcome")?;
            if !matches!(outcome, "succeeded" | "failed" | "cancelled") {
                return Err(Problem::bad());
            }
            (
                format!("run/{op}"),
                json!({"state":outcome,"id":v["backend_command_id"],"native":native,"finished_at":observed,"exit_code":v["exit_code"],"remote_exit_confirmed":true}),
            )
        }
        "release" => (
            format!("release/{env}"),
            json!({"state":if v["release_state"]=="detached"{"detached"}else{"deleted"},"native":native}),
        ),
        _ => return Err(Problem::bad()),
    };
    let _accepted = dispatch::ack(
        State(a.clone()),
        Path((manager, task)),
        Extension(peer),
        Json(json!({"generation":v["lease_generation"],"result":result})),
    )
    .await?;
    let persisted:String=sqlx::query_scalar("INSERT INTO asb_receipts(op,id,digest,body) VALUES($1,$2,$3,$4) ON CONFLICT(op,id) DO UPDATE SET id=excluded.id RETURNING digest").bind(op).bind(rid).bind(&hash).bind(v).fetch_one(&a.db).await?;
    if persisted != hash {
        return Err(Problem::conflict());
    }
    Ok(StatusCode::NO_CONTENT)
}
