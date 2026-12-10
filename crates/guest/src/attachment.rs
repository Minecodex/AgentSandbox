use crate::{fs as safe, private_dir, state};
use anyhow::{Context, Result, ensure};
use asb_protocol::{Job, safe_id};
use serde_json::{Value, json};
use std::{fs, io::Write, path::Path};
pub fn bind(owner: &str) -> Result<Value> {
    ensure!(safe_id(owner), "invalid attachment");
    let root = state();
    private_dir(&root)?;
    let file = root.join("attachment.owner");
    match fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&file)
    {
        Ok(mut f) => {
            f.write_all(owner.as_bytes())?;
            f.sync_all()?;
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e.into()),
    }
    ensure!(
        fs::read_to_string(file)? == owner,
        "attachment state belongs to another sandbox"
    );
    Ok(json!({"bound":true}))
}
fn directories(path: &Path) -> Result<Vec<std::path::PathBuf>> {
    if !path.is_dir() {
        return Ok(vec![]);
    }
    let mut result = vec![];
    for entry in fs::read_dir(path)? {
        let e = entry?;
        ensure!(
            e.file_type()?.is_dir() && e.file_name().to_str().is_some_and(safe_id),
            "unexpected private ledger entry"
        );
        result.push(e.path());
    }
    Ok(result)
}
/// Only the bound guest ledger can be retired. The operator's working directory is independent.
pub fn detach(owner: &str) -> Result<Value> {
    ensure!(
        safe_id(owner) && fs::read_to_string(state().join("attachment.owner"))? == owner,
        "original attachment required"
    );
    let root = state().canonicalize()?;
    let work = crate::workspace().canonicalize()?;
    ensure!(
        !root.starts_with(&work) && !work.starts_with(&root),
        "state and workspace must be separate"
    );
    let jobs = directories(&root.join("jobs"))?;
    let shells = directories(&root.join("shells"))?;
    let mut pending = false;
    for dir in &jobs {
        let job: Job = serde_json::from_value(safe::json_file(&dir.join("request"))?)?;
        ensure!(
            dir.file_name().and_then(|v| v.to_str()) == Some(job.id.as_str()),
            "foreign attempt"
        );
        if !matches!(
            crate::status(dir)?["state"].as_str(),
            Some("failed" | "succeeded" | "cancelled" | "error")
        ) {
            safe::atomic(&dir.join("cancel"), b"stop")?;
            pending = true;
        }
    }
    for dir in &shells {
        let view = safe::json_file(&dir.join("view"))?;
        ensure!(
            view["session_id"]
                == dir
                    .file_name()
                    .and_then(|v| v.to_str())
                    .context("shell identity")?,
            "foreign Shell"
        );
        if view["state"] != "closed" {
            safe::atomic(&dir.join("close"), b"1")?;
            pending = true;
        }
    }
    if pending {
        return Ok(json!({"state":"stopping"}));
    }
    for dir in jobs.into_iter().chain(shells) {
        ensure!(
            dir.canonicalize()?.starts_with(&root),
            "foreign state directory"
        );
        fs::remove_dir_all(dir)?;
    }
    Ok(json!({"state":"detached"}))
}
