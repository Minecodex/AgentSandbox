use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use sha2::Digest;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
    process::Command,
};
#[derive(Clone)]
pub struct WorkspaceSource {
    kind: String,
    directory: String,
    include: Vec<String>,
    commit: String,
    source_id: Option<String>,
}
impl WorkspaceSource {
    pub fn worktree(directory: &str, include: &[&str]) -> Self {
        Self {
            kind: "worktree".into(),
            directory: directory.into(),
            include: include.iter().map(|s| s.to_string()).collect(),
            commit: String::new(),
            source_id: None,
        }
    }
    pub fn git(repo: &str, commit: &str) -> Self {
        Self {
            kind: "git".into(),
            directory: repo.into(),
            include: vec![],
            commit: commit.into(),
            source_id: None,
        }
    }
    pub fn in_place(d: &str) -> Self {
        Self {
            kind: "inPlace".into(),
            directory: d.into(),
            include: vec![],
            commit: String::new(),
            source_id: None,
        }
    }
    pub fn uploaded(kind: &str, id: &str) -> Self {
        Self {
            kind: kind.into(),
            directory: String::new(),
            include: vec![],
            commit: String::new(),
            source_id: Some(id.into()),
        }
    }
    pub(super) async fn prepare(&self, s: &Session) -> Result<Value> {
        if let Some(id) = &self.source_id {
            return Ok(json!({"kind":self.kind,"source_id":id}));
        }
        if self.kind == "inPlace" {
            return Ok(json!({"kind":self.kind,"directory":self.directory}));
        }
        let src = self.clone();
        let mut v = tokio::task::spawn_blocking(move || src.bundle()).await??;
        v["session_id"] = json!(s.id);
        let out: Value =
            s.c.raw(Method::POST, "/workspace-sources", Some(v), None, None)
                .await?
                .json()
                .await?;
        Ok(json!({"kind":self.kind,"source_id":out["source_id"]}))
    }
    fn bundle(&self) -> Result<Value> {
        let temp;
        let root = if self.kind == "git" {
            ensure!(
                matches!(self.commit.len(), 40 | 64)
                    && self.commit.bytes().all(|b| b.is_ascii_hexdigit()),
                "full commit required"
            );
            temp = tempfile::tempdir()?;
            ensure!(
                Command::new("git")
                    .args(["clone", "--no-checkout", "--", &self.directory])
                    .arg(temp.path())
                    .status()?
                    .success(),
                "git clone failed"
            );
            temp.path()
        } else {
            Path::new(&self.directory)
        };
        let git = |args: &[&str]| -> Result<Vec<u8>> {
            let out = Command::new("git")
                .arg("-C")
                .arg(root)
                .args(args)
                .output()?;
            ensure!(out.status.success(), "git operation failed");
            Ok(out.stdout)
        };
        let split = |v: Vec<u8>| -> Result<BTreeSet<String>> {
            Ok(String::from_utf8(v)?
                .split('\0')
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .collect())
        };
        let file_modes = |raw: Vec<u8>| -> Result<BTreeMap<String, u32>> {
            let mut modes = BTreeMap::new();
            for row in String::from_utf8(raw)?
                .split('\0')
                .filter(|s| !s.is_empty())
            {
                let (header, name) = row.split_once('\t').context("Git file mode")?;
                let mode = header.split_whitespace().next().context("Git mode")?;
                ensure!(matches!(mode, "100644" | "100755"), "unsupported Git entry");
                modes.insert(name.to_owned(), u32::from_str_radix(mode, 8)? & 0o777);
            }
            Ok(modes)
        };
        let modes = if self.kind == "git" {
            file_modes(git(&["ls-tree", "-r", "-z", &self.commit])?)?
        } else {
            file_modes(git(&["ls-files", "--stage", "-z"])?)?
        };
        let (commit, paths) = if self.kind == "git" {
            (
                self.commit.clone(),
                modes.keys().cloned().collect::<BTreeSet<_>>(),
            )
        } else {
            let mut paths = modes.keys().cloned().collect::<BTreeSet<_>>();
            let untracked = split(git(&["ls-files", "--others", "--exclude-standard", "-z"])?)?;
            for f in &self.include {
                ensure!(untracked.contains(f), "invalid untracked path");
                paths.insert(f.clone());
            }
            (
                String::from_utf8(git(&["rev-parse", "HEAD"])?)?
                    .trim()
                    .into(),
                paths,
            )
        };
        let mut files = vec![];
        let mut size = 0;
        for name in paths {
            ensure!(
                Path::new(&name)
                    .components()
                    .all(|p| matches!(p, std::path::Component::Normal(_))),
                "invalid path"
            );
            let mut mode = modes.get(&name).copied().unwrap_or(0o644);
            let bytes = if self.kind == "git" {
                git(&["show", &format!("{commit}:{name}")])?
            } else {
                let file = root.join(&name);
                if !file.exists() {
                    continue;
                }
                ensure!(
                    file.canonicalize()?.starts_with(root.canonicalize()?)
                        && file.symlink_metadata()?.is_file(),
                    "invalid source entry"
                );
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    mode = file.metadata()?.permissions().mode() & 0o777;
                }
                fs::read(file)?
            };
            size += bytes.len();
            ensure!(size <= 16 << 20 && files.len() < 2048, "source limit");
            files.push(json!({"mode":mode,"path":name,"base64":STANDARD.encode(&bytes),"sha256":hex::encode(sha2::Sha256::digest(&bytes))}));
        }
        Ok(json!({"base_commit":commit,"files":files}))
    }
}
