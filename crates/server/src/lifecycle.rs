use crate::base::*;
use sqlx::Row;

pub fn can_start(action: &str, state: &str) -> bool {
    matches!(
        (action, state),
        ("pause" | "snapshot", "running") | ("resume", "paused")
    )
}

pub fn shell_completion(kind: &str, state: &str) -> Option<&'static str> {
    match (kind, state) {
        ("shell_open", "open") => Some("open"),
        ("shell_open" | "shell_close", "closed" | "rejected") => Some("closed"),
        _ => None,
    }
}

/// Unclaimed lifecycle work has no external effects. In-flight work retains its
/// original lease and must settle before deleting the backend it is still using.
pub async fn cancel_unclaimed(tx: &mut Tx<'_>, env: &str) -> Api<()> {
    let cancelled = sqlx::query("UPDATE asb_tasks SET done=true,leased_until=NULL,payload=payload||jsonb_build_object('cancelled_reason','workspace_draining') WHERE env=$1 AND NOT done AND generation=0 AND kind IN ('snapshot','pause','resume','shell_open','shell_close') RETURNING kind,payload")
        .bind(env).fetch_all(&mut **tx).await?;
    for r in cancelled {
        let kind: String = r.get("kind");
        if kind.starts_with("shell_") {
            let payload: serde_json::Value = r.get("payload");
            sqlx::query(
                "UPDATE asb_shells SET state='closed',closed=now(),cwd='' WHERE env=$1 AND id=$2",
            )
            .bind(env)
            .bind(payload["id"].as_str())
            .execute(&mut **tx)
            .await?;
        }
    }
    Ok(())
}

pub async fn pending(tx: &mut Tx<'_>, env: &str) -> Api<bool> {
    Ok(sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM asb_tasks WHERE env=$1 AND NOT done AND kind IN ('snapshot','pause','resume','shell_open','shell_close'))")
        .bind(env).fetch_one(&mut **tx).await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shell_close_requires_its_own_terminal_receipt() {
        assert_eq!(shell_completion("shell_open", "open"), Some("open"));
        assert_eq!(shell_completion("shell_open", "closed"), Some("closed"));
        assert_eq!(shell_completion("shell_close", "closed"), Some("closed"));
        for state in ["open", "opening", "closing", "retry", "unknown"] {
            assert_eq!(shell_completion("shell_close", state), None);
        }
        assert_eq!(shell_completion("shell_open", "opening"), None);
        assert_eq!(shell_completion("shell_open", "rejected"), Some("closed"));
    }
    #[test]
    fn lifecycle_requires_the_expected_idle_state() {
        for action in ["snapshot", "pause", "resume"] {
            for state in [
                "provisioning",
                "updating",
                "draining",
                "terminated",
                "failed",
            ] {
                assert!(!can_start(action, state));
            }
        }
        assert!(can_start("snapshot", "running"));
        assert!(can_start("pause", "running"));
        assert!(can_start("resume", "paused"));
        assert!(!can_start("resume", "running"));
        assert!(!can_start("snapshot", "paused"));
    }
}
