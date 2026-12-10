use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};
pub fn workspace(root: &Path, exclude: &[String]) -> Result<Value> {
    let mut dirs = vec![PathBuf::new()];
    let mut files = Vec::new();
    let mut size = 0;
    let mut entries = 0;
    let mut scanned = 0;
    while let Some(dir) = dirs.pop() {
        for ent in fs::read_dir(root.join(&dir))? {
            let ent = ent?;
            let path = dir.join(ent.file_name());
            scanned += 1;
            ensure!(scanned <= 100000, "workspace snapshot scan limit");
            let name = path
                .to_str()
                .ok_or_else(|| anyhow::anyhow!("non-UTF8 snapshot path"))?
                .replace('\\', "/");
            if exclude.iter().any(|pattern| {
                crate::filesystem::glob(pattern, &name)
                    || pattern.strip_suffix("/**").is_some_and(|prefix| {
                        name == prefix || name.starts_with(&(prefix.to_owned() + "/"))
                    })
            }) {
                continue;
            }
            entries += 1;
            ensure!(
                entries <= 2048,
                "workspace snapshot entry limit / 工作区快照目录项超过 2048，可排除依赖与缓存目录"
            );
            let kind = ent.file_type()?;
            if kind.is_dir() {
                dirs.push(path);
                continue;
            }
            ensure!(
                kind.is_file(),
                "unsupported workspace snapshot entry / 快照不支持此目录项: {name}"
            );
            let name = path
                .to_str()
                .ok_or_else(|| anyhow::anyhow!("non-UTF8 path"))?
                .replace('\\', "/");
            let f = crate::fs::open(root, &name, false)?;
            #[cfg(unix)]
            let mode = {
                use std::os::unix::fs::PermissionsExt;
                f.metadata()?.permissions().mode() & 0o777
            };
            #[cfg(not(unix))]
            let mode = 0o644u32;
            let mut b = vec![];
            f.take((16 * 1024 * 1024 - size + 1) as u64)
                .read_to_end(&mut b)?;
            size += b.len();
            ensure!(
                size <= 16 * 1024 * 1024,
                "workspace snapshot byte limit / 工作区快照内容超过 16 MiB，可排除依赖与缓存目录"
            );
            files.push(
                json!({"mode":mode,"path":name,"base64":STANDARD.encode(&b),"sha256":asb_protocol::digest(&b)}),
            );
        }
    }
    files.sort_by(|a, b| a["path"].as_str().cmp(&b["path"].as_str()));
    Ok(json!({"files":files}))
}
