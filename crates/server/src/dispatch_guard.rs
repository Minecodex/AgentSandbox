use crate::{base::*, environments::drain, queue};
use serde_json::{Value, json};
use sqlx::{Row, postgres::PgRow};

/// First dispatch is the admission boundary. A later lease must only recover the
/// original attempt, so policy changes never discard an uncertain remote result.
pub async fn before_lease(tx: &mut Tx<'_>, task: &PgRow) -> Api<bool> {
    let kind: &str = task.get("kind");
    if task.get::<String, _>("env_state") == "terminated"
        && matches!(
            kind,
            "create" | "snapshot" | "pause" | "resume" | "shell_open" | "shell_close"
        )
    {
        let env: &str = task.get("env");
        crate::lifecycle::cancel_unclaimed(tx, env).await?;
        sqlx::query("UPDATE asb_tasks SET done=true,leased_until=NULL WHERE id=$1")
            .bind(task.get::<&str, _>("id"))
            .execute(&mut **tx)
            .await?;
        return Ok(false);
    }
    // A draining create only probes whether the original allocation exists. It
    // must remain available as cleanup even when it was never previously leased.
    if kind == "create" && task.get::<String, _>("env_state") == "draining" {
        return Ok(true);
    }
    if task.get::<i64, _>("generation") != 0
        || !matches!(
            kind,
            "create" | "run" | "shell_open" | "snapshot" | "pause" | "resume"
        )
    {
        return Ok(true);
    }
    let env: &str = task.get("env");
    let id: &str = task.get("id");
    let p: &str = task.get("project");
    let r=sqlx::query("SELECT p.config,m.report,p.enabled AND m.enabled AND e.expires>now() AND e.release_request IS NULL AND e.revision=m.revision AS valid FROM asb_env e JOIN asb_projects p ON p.id=e.project JOIN asb_managers m ON m.id=e.manager WHERE e.id=$1")
        .bind(env).fetch_one(&mut **tx).await?;
    let cfg: Value = r.get("config");
    let report: Value = r.get("report");
    let mut valid = r.get::<bool, _>("valid") && allowed(&cfg, task.get("manager"));
    if let Some(op) = task.get::<Option<String>, _>("op") {
        valid &= queue::revalidate(tx, &op, false).await?;
        if !valid {
            queue::finish(tx, &op, "blocked", "admission_changed").await?;
        }
    } else if kind == "create" {
        let spec: Value = task.get("spec");
        valid &= task.get::<String, _>("env_state") == "provisioning"
            && report["runtimes"]
                .as_array()
                .is_some_and(|rs| rs.contains(&spec["runtime"]));
        let ops: Vec<String> =
            sqlx::query_scalar("SELECT id FROM asb_ops WHERE env=$1 AND state='provisioning'")
                .bind(env)
                .fetch_all(&mut **tx)
                .await?;
        for op in &ops {
            valid &= queue::revalidate(tx, op, true).await?;
        }
        if !valid {
            for op in ops {
                queue::finish(tx, &op, "blocked", "admission_changed").await?;
            }
            sqlx::query("UPDATE asb_env SET state='failed',release_info=$2 WHERE id=$1")
                .bind(env).bind(json!({"state":"rejected","code":"AdmissionChanged","message":{"en":"Admission changed before first dispatch","zh":"首次派发前准入条件发生变化"}}))
                .execute(&mut **tx).await?;
        }
    } else {
        valid &= has(
            &report,
            if kind == "resume" {
                "pause"
            } else if kind == "shell_open" {
                "shell"
            } else {
                kind
            },
        );
        if !valid && kind == "shell_open" {
            let q: Value = task.get("payload");
            sqlx::query(
                "UPDATE asb_shells SET state='closed',closed=now(),cwd='' WHERE env=$1 AND id=$2",
            )
            .bind(env)
            .bind(q["id"].as_str())
            .execute(&mut **tx)
            .await?;
        } else if !valid {
            sqlx::query("UPDATE asb_env SET state=$2 WHERE id=$1 AND state='updating' AND release_request IS NULL")
                .bind(env).bind(if kind == "resume" { "paused" } else { "running" }).execute(&mut **tx).await?;
        }
    }
    if !valid {
        sqlx::query("UPDATE asb_tasks SET done=true,leased_until=NULL,payload=payload||jsonb_build_object('cancelled_reason','admission_changed') WHERE id=$1")
            .bind(id).execute(&mut **tx).await?;
        let once: bool = sqlx::query_scalar("SELECT one_shot FROM asb_env WHERE id=$1")
            .bind(env)
            .fetch_one(&mut **tx)
            .await?;
        if once {
            drain(tx, p, env, false).await?;
        }
    }
    Ok(valid)
}
