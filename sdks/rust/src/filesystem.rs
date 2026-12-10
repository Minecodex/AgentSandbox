use crate::*;
#[derive(Clone, Default, Serialize)]
pub struct FilesystemOpts {
    #[serde(skip)]
    pub expected_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<u32>,
    pub parents: bool,
    pub recursive: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub depth: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offset: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limit: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pattern: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destination: Option<String>,
    #[serde(skip)]
    pub command: RunCommandOpts,
}
pub struct WriteEntry {
    pub path: String,
    pub data: Vec<u8>,
    pub mode: Option<u32>,
    pub parents: bool,
}
pub fn workspace_path(path: &str, root: bool) -> Result<String> {
    let mut p = path.replace('\\', "/");
    for prefix in ["/workspace", "C:/workspace"] {
        if p.eq_ignore_ascii_case(prefix) {
            p = ".".into();
        } else if p
            .to_ascii_lowercase()
            .starts_with(&(prefix.to_ascii_lowercase() + "/"))
        {
            p = p[prefix.len() + 1..].into();
        }
    }
    if root && (p.is_empty() || p == ".") {
        return Ok(".".into());
    }
    ensure!(
        !p.is_empty()
            && !p.contains([':', '\0'])
            && p.split('/').all(|s| !matches!(s, "" | "." | "..")),
        "path must stay in workspace / 路径必须位于工作区"
    );
    Ok(p)
}
impl Files<'_> {
    pub async fn write_files(
        &self,
        entries: &[WriteEntry],
        opts: RunCommandOpts,
    ) -> Result<Vec<Execution>> {
        use sha2::Digest;
        let mut out = vec![];
        for (index, v) in entries.iter().enumerate() {
            let mut command = opts.clone();
            if let Some(key) = &opts.key {
                command.key = Some(hex::encode(sha2::Sha256::digest(format!(
                    "{key}:files:{index}"
                ))));
            }
            out.push(
                self.write_bytes(
                    &v.path,
                    &v.data,
                    FilesystemOpts {
                        mode: v.mode,
                        parents: v.parents,
                        command,
                        ..Default::default()
                    },
                )
                .await?,
            );
        }
        Ok(out)
    }
    async fn operation(&self, action: &str, path: &str, o: FilesystemOpts) -> Result<Execution> {
        self.0.s.run(self.0.env()?,json!({"type":format!("files.{action}"),"path":workspace_path(path,matches!(action,"list"|"search"|"stat"))?,"file_options":o}),o.command).await
    }
    pub async fn write_bytes(
        &self,
        path: &str,
        data: &[u8],
        o: FilesystemOpts,
    ) -> Result<Execution> {
        use base64::Engine;
        let mut opts = serde_json::to_value(&o)?;
        opts["data_base64"] = json!(base64::engine::general_purpose::STANDARD.encode(data));
        self.0.s.run(self.0.env()?,json!({"type":"files.write","path":workspace_path(path,false)?,"file_options":opts,"expected_version":o.expected_version}),o.command).await
    }
    pub async fn read_range(&self, path: &str, offset: u64, limit: u64) -> Result<Value> {
        Ok(self
            .operation(
                "read",
                path,
                FilesystemOpts {
                    offset: Some(offset),
                    limit: Some(limit),
                    ..Default::default()
                },
            )
            .await?
            .file)
    }
    pub async fn read_chunks<F>(&self, path: &str, mut accept: F) -> Result<()>
    where
        F: FnMut(Vec<u8>) -> Result<()>,
    {
        use base64::Engine;
        let mut offset = 0;
        let mut version = None;
        loop {
            let f = self.read_range(path, offset, 1024 * 1024).await?;
            let sha = f["version"].as_str().context("file version")?.to_owned();
            ensure!(
                version.as_ref().is_none_or(|v| v == &sha),
                "FileChanged: file changed during read / 读取期间文件已变化"
            );
            version = Some(sha);
            let data = base64::engine::general_purpose::STANDARD
                .decode(f["base64"].as_str().context("file bytes")?)?;
            {
                use sha2::Digest;
                ensure!(
                    Some(hex::encode(sha2::Sha256::digest(&data))).as_deref()
                        == f["chunk_sha256"].as_str(),
                    "file chunk checksum mismatch / 文件分块校验失败"
                );
            }
            let empty = data.is_empty();
            if !empty {
                accept(data)?;
            }
            if f["has_more"] != true || empty {
                return Ok(());
            }
            offset = f["next_offset"].as_u64().context("file cursor")?;
        }
    }
    pub async fn read_text(&self, path: &str) -> Result<String> {
        Ok(String::from_utf8(self.read_bytes(path).await?)?)
    }
    pub async fn list_directory(&self, path: &str, o: FilesystemOpts) -> Result<Value> {
        Ok(self.operation("list", path, o).await?.file)
    }
    pub async fn search(&self, path: &str, pattern: &str, mut o: FilesystemOpts) -> Result<Value> {
        o.pattern = Some(pattern.into());
        Ok(self.operation("search", path, o).await?.file)
    }
    pub async fn stat(&self, path: &str) -> Result<Value> {
        Ok(self.operation("stat", path, Default::default()).await?.file)
    }
    pub async fn mkdir(&self, path: &str, o: FilesystemOpts) -> Result<Execution> {
        self.operation("mkdir", path, o).await
    }
    pub async fn remove(&self, path: &str, o: FilesystemOpts) -> Result<Execution> {
        self.operation("remove", path, o).await
    }
    pub async fn rename(
        &self,
        path: &str,
        destination: &str,
        mut o: FilesystemOpts,
    ) -> Result<Execution> {
        o.destination = Some(workspace_path(destination, false)?);
        self.operation("rename", path, o).await
    }
    pub async fn chmod(&self, path: &str, mode: u32) -> Result<Execution> {
        self.operation(
            "chmod",
            path,
            FilesystemOpts {
                mode: Some(mode),
                ..Default::default()
            },
        )
        .await
    }
}
