use crate::base::*;
use serde_json::{Value, json};
use sqlx::Row;
pub async fn promote(tx: &mut Tx<'_>) -> Api<()> {
    let expired: Vec<String> =
        sqlx::query_scalar("SELECT id FROM asb_ops WHERE state='waiting' AND deadline<=now()")
            .fetch_all(&mut **tx)
            .await?;
    for id in expired {
        finish(tx, &id, "timedOut", "queue_timed_out").await?;
    }
    let queue=sqlx::query("SELECT DISTINCT ON(o.project,e.spec->>'workspace_key') o.id,o.env,o.project,e.manager,p.config FROM asb_ops o JOIN asb_env e ON e.id=o.env JOIN asb_projects p ON p.id=o.project WHERE o.state='waiting' AND NOT EXISTS(SELECT 1 FROM asb_ops b JOIN asb_env other ON other.id=b.env WHERE b.project=o.project AND other.spec->>'workspace_key'=e.spec->>'workspace_key' AND (b.state IN ('provisioning','unknown') OR b.state='running' AND (NOT b.background OR b.native IS NULL))) ORDER BY o.project,e.spec->>'workspace_key',o.created,o.id").fetch_all(&mut **tx).await?;
    for r in queue {
        let cfg: Value = r.get("config");
        let manager: &str = r.get("manager");
        let op: &str = r.get("id");
        let p: &str = r.get("project");
        if !revalidate(tx, op, false).await? {
            finish(tx, op, "blocked", "admission_changed").await?;
            continue;
        }
        let slots = crate::initialization::slots(tx, p, r.get("env")).await?;
        if slots >= cfg["parallel"].as_i64().unwrap_or(8) {
            continue;
        }
        sqlx::query("UPDATE asb_ops SET state='provisioning' WHERE id=$1")
            .bind(op)
            .execute(&mut **tx)
            .await?;
        task(
            tx,
            &format!("run/{op}"),
            r.get("env"),
            Some(op),
            manager,
            "run",
            json!({}),
        )
        .await?;
    }
    Ok(())
}

/// Shared by queue promotion and the first runner lease. Claimed work must instead
/// reconcile its original outcome even after an administrator disables admission.
pub async fn revalidate(tx: &mut Tx<'_>, op: &str, creating: bool) -> Api<bool> {
    let r=sqlx::query("SELECT o.request,o.required_evidence,e.id AS env,e.manager,e.spec,e.state,p.config,m.report,p.enabled AND m.enabled AND e.revision=m.revision AND e.expires>now() AND e.release_request IS NULL AND coalesce(m.heartbeat>now()-interval '30 seconds',false) AND (o.credential_digest IS NULL OR EXISTS(SELECT 1 FROM asb_tokens t WHERE t.project=o.project AND t.enabled AND t.digest=o.credential_digest)) AS valid FROM asb_ops o JOIN asb_env e ON e.id=o.env JOIN asb_projects p ON p.id=o.project JOIN asb_managers m ON m.id=e.manager WHERE o.id=$1").bind(op).fetch_one(&mut **tx).await?;
    let cfg: Value = r.get("config");
    let req: Value = r.get("request");
    let spec: Value = r.get("spec");
    let report: Value = r.get("report");
    let mut required: std::collections::BTreeSet<String> =
        serde_json::from_value(r.get("required_evidence")).unwrap_or_default();
    required.extend(
        cfg["required_evidence"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_owned),
    );
    let shell_ok = if req["call"]["type"] == "shell.run" {
        sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM asb_shells WHERE id=$1 AND env=$2 AND state='open')",
        )
        .bind(req["call"]["shell_session_id"].as_str())
        .bind(r.get::<String, _>("env"))
        .fetch_one(&mut **tx)
        .await?
    } else {
        true
    };
    let files = req["call"]["type"]
        .as_str()
        .is_some_and(|k| k.starts_with("files."))
        || req["outputs"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|f| f["required"] == true);
    let valid = r.get::<bool, _>("valid")
        && allowed(&cfg, r.get("manager"))
        && (r.get::<String, _>("state") == if creating { "provisioning" } else { "running" })
        && shell_ok
        && required.iter().all(|k| has(&report, k))
        && (!files || has(&report, "files"))
        && (req["call"]["background"] != true || has(&report, "background"))
        && (req["call"]["type"] != "http.request" || has(&report, "http_service"))
        && (req["call"]["type"] != "terminal.open" || has(&report, "pty"))
        && (req["run_timeout_ms"].is_null() || has(&report, "interrupt"))
        && (cfg["network"].is_null()
            || cfg["network"]["mode"] == "inherit"
            || cfg["network"] == spec["network"]
            || spec["network"]["mode"] == "deny");
    if valid {
        sqlx::query("UPDATE asb_ops SET required_evidence=$2 WHERE id=$1")
            .bind(op)
            .bind(json!(required))
            .execute(&mut **tx)
            .await?;
    }
    Ok(valid)
}
pub async fn reserve_file(tx: &mut Tx<'_>, p: &str, op: &str, f: &Value) -> Api<()> {
    let mut state = f["status"].as_str().unwrap_or("failed");
    let mut reason = f["reason_code"].as_str();
    if !matches!(state, "staged" | "failed" | "missing") {
        return Err(Problem::bad());
    }
    let size = f["size_bytes"].as_i64();
    if state == "staged" {
        let bytes = size.filter(|n| *n >= 0).ok_or_else(Problem::bad)?;
        let sha = f["sha256"]
            .as_str()
            .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or_else(Problem::bad)?;
        let _ = sha;
        let r=sqlx::query("SELECT config,(SELECT coalesce(sum(f.size),0)::bigint FROM asb_files f JOIN asb_ops o ON o.id=f.op WHERE o.project=p.id AND f.state IN('staged','ready')) used FROM asb_projects p WHERE id=$1").bind(p).fetch_one(&mut **tx).await?;
        let config: Value = r.get("config");
        if bytes > config["file_limit_bytes"].as_i64().unwrap_or(256 << 20) {
            state = "failed";
            reason = Some("file_too_large");
        } else if bytes
            > config["storage_bytes"]
                .as_i64()
                .unwrap_or(1 << 30)
                .saturating_sub(r.get("used"))
        {
            state = "failed";
            reason = Some("storage_full");
        }
    }
    sqlx::query("UPDATE asb_files SET state=$3,size=$4,sha=$5,reason=$6,staged=now() WHERE op=$1 AND path=$2 AND state='pending'").bind(op).bind(f["path"].as_str()).bind(state).bind(size).bind(f["sha256"].as_str()).bind(reason).execute(&mut **tx).await?;
    Ok(())
}

/// Settle files and the undispatched task together with a queue terminal state.
pub async fn finish(tx: &mut Tx<'_>, op: &str, state: &str, reason: &str) -> Api<()> {
    let r = sqlx::query("SELECT project,session FROM asb_ops WHERE id=$1")
        .bind(op)
        .fetch_one(&mut **tx)
        .await?;
    touch(tx, r.get("project"), r.get("session"), None).await?;
    sqlx::query("UPDATE asb_ops SET state=$2,terminal_at=now(),cancel=CASE WHEN $2='queue_cancelled' THEN 'confirmed' ELSE cancel END WHERE id=$1")
        .bind(op).bind(state).execute(&mut **tx).await?;
    sqlx::query("UPDATE asb_tasks SET done=true WHERE op=$1 AND generation=0")
        .bind(op)
        .execute(&mut **tx)
        .await?;
    sqlx::query("UPDATE asb_files SET state='failed',reason=$2 WHERE op=$1 AND state='pending'")
        .bind(op)
        .bind(reason)
        .execute(&mut **tx)
        .await?;
    Ok(())
}
