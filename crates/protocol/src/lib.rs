pub mod channels;
pub mod network;
pub mod runtime;
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

pub fn new_id() -> String {
    Uuid::new_v4().to_string()
}
pub fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}
pub fn digest(data: impl AsRef<[u8]>) -> String {
    hex::encode(Sha256::digest(data.as_ref()))
}
pub fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        && id != "."
        && id != ".."
}
pub fn relative_path(path: &str) -> bool {
    !path.is_empty()
        && path.trim() == path
        && !path.contains(['*', '?'])
        && path.len() <= 4096
        && !path.contains(['\\', ':', '\0'])
        && path
            .split('/')
            .all(|p| !p.is_empty() && p != "." && p != ".." && !p.chars().any(char::is_control))
}
pub fn valid_metadata(map: &BTreeMap<String, String>) -> bool {
    map.len() <= 128
        && map
            .iter()
            .all(|(k, v)| !k.starts_with("agentsandbox.io/") && k.len() <= 128 && v.len() <= 2048)
}
#[derive(Clone, Serialize, Deserialize, Debug, Default, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Label {
    pub key: String,
    pub value: String,
}
pub fn labels_ok(labels: &[Label]) -> bool {
    let mut keys = BTreeSet::new();
    labels.len() <= 64
        && labels.iter().all(|l| {
            !l.key.is_empty() && l.key.len() <= 128 && l.value.len() <= 2048 && keys.insert(&l.key)
        })
}
#[derive(Clone, Serialize, Deserialize, Debug, Default)]
#[serde(deny_unknown_fields)]
pub struct Call {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub argv: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default)]
    pub background: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_options: Option<FileOptions>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub envs: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub http: Option<ServiceRequest>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell_session_id: Option<String>,
    #[serde(default)]
    pub labels: Vec<Label>,
}
impl Call {
    pub fn validate(&self) -> Result<()> {
        ensure!(labels_ok(&self.labels), "invalid call labels");
        ensure!(valid_envs(&self.envs), "invalid command environment");
        if let Some(cwd) = &self.cwd {
            let windows = cwd.replace('\\', "/");
            let valid_windows = windows.eq_ignore_ascii_case("C:/workspace")
                || windows
                    .strip_prefix("C:/workspace/")
                    .is_some_and(relative_path);
            ensure!(
                cwd == "/workspace"
                    || relative_path(cwd.trim_start_matches("/workspace/"))
                    || valid_windows,
                "invalid working directory"
            );
        }
        if self.kind == "exec" {
            ensure!(
                self.argv.is_some() != self.command.is_some(),
                "supply exactly one command representation"
            );
            if let Some(argv) = &self.argv {
                ensure!(
                    argv.len() <= 4096 && argv.iter().all(|v| !v.contains('\0')),
                    "invalid argv"
                );
            }
            ensure!(
                self.command.as_ref().is_none_or(|s| !s.contains('\0')),
                "invalid shell command"
            );
        }
        match self.kind.as_str() {
            "exec" => ensure!(
                self.command.as_ref().is_some_and(|c| !c.trim().is_empty())
                    ^ self
                        .argv
                        .as_ref()
                        .is_some_and(|a| !a.is_empty() && !a[0].is_empty()),
                "supply argv or command"
            ),
            "files.write" => ensure!(
                !self.background
                    && self.path.as_deref().is_some_and(relative_path)
                    && (self.text.is_some()
                        ^ self
                            .file_options
                            .as_ref()
                            .is_some_and(|v| v.data_base64.is_some())),
                "invalid file write"
            ),
            "files.read" => ensure!(
                !self.background && self.path.as_deref().is_some_and(relative_path),
                "invalid file read"
            ),
            "files.list" | "files.search" | "files.stat" => ensure!(
                !self.background
                    && self
                        .path
                        .as_deref()
                        .is_some_and(|p| p == "." || relative_path(p)),
                "invalid filesystem query"
            ),
            "files.mkdir" | "files.remove" | "files.rename" | "files.chmod" => ensure!(
                !self.background && self.path.as_deref().is_some_and(relative_path),
                "invalid filesystem mutation"
            ),
            "shell.run" => ensure!(
                !self.background
                    && self.shell_session_id.as_deref().is_some_and(safe_id)
                    && self.command.as_ref().is_some_and(|s| !s.is_empty()),
                "invalid shell command"
            ),
            "terminal.open" => {
                ensure!(
                    self.background && self.command.is_none() && self.shell_session_id.is_none(),
                    "terminal requires a bound background execution"
                );
                if let Some(argv) = &self.argv {
                    ensure!(
                        !argv.is_empty()
                            && argv.len() <= 128
                            && argv.iter().all(|v| !v.contains('\0')),
                        "invalid terminal command"
                    );
                }
            }
            "http.request" => {
                ensure!(!self.background, "HTTP request cannot be backgrounded");
                self.http.as_ref().context("service request")?.validate()?;
            }
            _ => bail!("unsupported call"),
        }
        if self.kind.starts_with("files.") {
            let o = self.file_options.clone().unwrap_or_default();
            ensure!(
                o.depth.is_none_or(|n| n <= 16) && o.limit.is_none_or(|n| n <= 1024 * 1024),
                "invalid filesystem bound"
            );
            ensure!(
                o.mode.is_none_or(|n| n <= 0o777),
                "invalid file permissions"
            );
            ensure!(
                o.pattern
                    .as_ref()
                    .is_none_or(|p| p.len() <= 256 && !p.contains(['\0', '\\'])),
                "invalid search pattern"
            );
            if self.kind == "files.rename" {
                ensure!(
                    o.destination.as_deref().is_some_and(relative_path),
                    "invalid destination"
                );
            }
            if self.kind == "files.chmod" {
                ensure!(o.mode.is_some(), "file permissions required");
            }
            if let Some(b) = &o.data_base64 {
                ensure!(b.len() <= 22_369_624, "binary write limit");
            }
            ensure!(
                self.text
                    .as_ref()
                    .is_none_or(|t| t.len() <= 16 * 1024 * 1024),
                "file write limit"
            );
        }
        Ok(())
    }
}
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct FileOptions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_base64: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub destination: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pattern: Option<String>,
    #[serde(default)]
    pub recursive: bool,
    #[serde(default)]
    pub parents: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub depth: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offset: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u64>,
}
pub fn valid_envs(envs: &BTreeMap<String, String>) -> bool {
    envs.len() <= 128
        && envs.iter().all(|(k, v)| {
            !k.starts_with("ASB_")
                && k.len() <= 128
                && k.as_bytes()
                    .first()
                    .is_some_and(|b| b.is_ascii_alphabetic() || *b == b'_')
                && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                && v.len() <= 65536
                && !v.contains('\0')
        })
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ServiceRequest {
    pub port: u16,
    pub method: String,
    pub path: String,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default)]
    pub body_base64: String,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}
impl ServiceRequest {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.port > 0
                && matches!(
                    self.method.as_str(),
                    "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS"
                ),
            "invalid service method or port"
        );
        ensure!(
            self.path.starts_with('/')
                && !self.path.starts_with("//")
                && !self.path.contains(['\r', '\n', '\0', '#', '\\'])
                && self.path.len() <= 8192,
            "invalid service path"
        );
        ensure!(
            self.headers.len() <= 64
                && self.headers.iter().all(|(k, v)| !k.is_empty()
                    && k.len() <= 128
                    && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                    && v.len() <= 8192
                    && !v.contains(['\r', '\n', '\0'])),
            "invalid service headers"
        );
        ensure!(
            self.body_base64.len() <= 5_592_408
                && self.timeout_ms.is_none_or(|v| (1..=30000).contains(&v)),
            "service request exceeds bounds"
        );
        Ok(())
    }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct OutputSpec {
    pub path: String,
    pub required: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Submit {
    pub session_id: String,
    pub environment: Value,
    pub call: Call,
    #[serde(default)]
    pub session_labels: Option<Vec<Label>>,
    #[serde(default)]
    pub required_evidence: Vec<String>,
    #[serde(default)]
    pub outputs: Vec<OutputSpec>,
    #[serde(default)]
    pub wait_timeout_ms: Option<u64>,
    #[serde(default)]
    pub run_timeout_ms: Option<u64>,
    #[serde(default)]
    pub network: Option<Value>,
}
impl Submit {
    pub fn validate(&self) -> Result<()> {
        self.call.validate()?;
        validate_target(&self.environment)?;
        ensure!(
            safe_id(&self.session_id) && self.session_labels.as_ref().is_none_or(|s| labels_ok(s)),
            "invalid session or labels"
        );
        ensure!(
            self.wait_timeout_ms.is_none_or(|n| n <= 120000)
                && self
                    .run_timeout_ms
                    .is_none_or(|n| (1000..=86400000).contains(&n)),
            "invalid duration"
        );
        ensure!(
            self.required_evidence
                .iter()
                .all(|v| matches!(v.as_str(), "workspace_diff" | "egress_destination")),
            "unknown evidence requirement"
        );
        let mut paths = BTreeSet::new();
        ensure!(
            self.outputs.len() <= 64
                && self
                    .outputs
                    .iter()
                    .all(|f| relative_path(&f.path) && paths.insert(&f.path)),
            "invalid or duplicate output"
        );
        let bound = self.environment["mode"] == "connect";
        ensure!(
            bound
                || !(self.call.background
                    || self.call.kind == "shell.run"
                    || self.call.kind == "terminal.open"),
            "reusable sandbox required"
        );
        ensure!(
            !(self.call.kind.starts_with("files.") && self.run_timeout_ms.is_some()),
            "invalid file deadline"
        );
        Ok(())
    }
    pub fn fingerprint(&self) -> String {
        let mut q = self.clone();
        if q.call
            .file_options
            .as_ref()
            .is_some_and(|o| o == &FileOptions::default())
        {
            q.call.file_options = None;
        }
        q.call.labels.sort_by(|a, b| a.key.cmp(&b.key));
        if let Some(v) = &mut q.session_labels {
            v.sort_by(|a, b| a.key.cmp(&b.key));
        }
        q.outputs.sort_by(|a, b| a.path.cmp(&b.path));
        q.required_evidence.sort();
        q.required_evidence.dedup();
        digest(serde_json::to_vec(&q).expect("serializable request"))
    }
}
pub fn file_mode(mode: Option<&Value>) -> Result<u32> {
    match mode {
        None => Ok(0o644),
        Some(value) => {
            let n = value.as_u64().context("invalid file permissions")?;
            ensure!(n <= 0o777, "ordinary file permissions required");
            Ok(n as u32)
        }
    }
}
pub fn trace(parent: Option<&str>) -> Result<Value> {
    let random = Uuid::new_v4().simple().to_string();
    let (tid, span, flags) = if let Some(header) = parent {
        let p: Vec<_> = header.split('-').collect();
        ensure!(
            p.len() == 4
                && p[0] == "00"
                && p[1].len() == 32
                && p[2].len() == 16
                && p[3].len() == 2
                && p[1..].iter().all(|p| p
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
                && p[1..3].iter().all(|p| p.bytes().any(|b| b != b'0')),
            "invalid traceparent"
        );
        (p[1].to_owned(), Some(p[2]), p[3])
    } else {
        (Uuid::new_v4().simple().to_string(), None, "01")
    };
    Ok(json!({"trace_id":tid,"span_id":&random[..16],"parent_span_id":span,"trace_flags":flags}))
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Job {
    pub id: String,
    pub call: Call,
    #[serde(default)]
    pub outputs: Vec<OutputSpec>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub capture_diff: bool,
    #[serde(default = "default_limit")]
    pub output_limit: u64,
}
fn default_limit() -> u64 {
    256 * 1024 * 1024
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Dispatch {
    pub task_id: String,
    pub generation: i64,
    pub kind: String,
    pub project: String,
    pub sandbox: String,
    pub manager: String,
    pub revision: i64,
    pub native: Option<String>,
    pub spec: Value,
    pub operation: Option<String>,
    pub attempt: Option<String>,
    pub payload: Value,
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paths_and_parents() {
        for path in ["", "../a", "a/../b", "/a", "C:/temp", "sub\\a", "a//b"] {
            assert!(!relative_path(path));
        }
        assert!(relative_path("build/example.txt"));
        assert!(
            trace(Some(
                "00-00000000000000000000000000000000-1234567890abcdef-01"
            ))
            .is_err()
        );
    }
    #[test]
    fn stable_request() {
        let mut s:Submit=serde_json::from_value(json!({"environment":{"mode":"connect"},"session_id":"s","call":{"type":"exec","argv":["pwd"],"labels":[{"key":"b","value":"2"},{"key":"a","value":"1"}]}})).unwrap();
        let id = s.fingerprint();
        s.call.labels.reverse();
        assert_eq!(id, s.fingerprint());
        s.call.command = Some("pwd".into());
        assert!(s.validate().is_err());
    }
}

pub fn validate_target(value: &Value) -> Result<()> {
    let fields = value.as_object().context("environment must be an object")?;
    let allowed = [
        "mode",
        "runtime",
        "manager_id",
        "node_id",
        "artifact",
        "resources",
        "ttl_minutes",
        "host",
        "credential_ref",
        "trust_ref",
        "metadata",
        "network",
        "workspace_source",
        "sandbox_id",
        "envs",
        "initialization",
        "workspace_volume",
    ];
    ensure!(
        fields.keys().all(|k| allowed.contains(&k.as_str())),
        "unsupported environment option"
    );
    if value["mode"] == "connect" {
        ensure!(
            fields
                .keys()
                .all(|k| matches!(k.as_str(), "mode" | "sandbox_id")),
            "connected environments cannot override their specification"
        );
    }
    runtime::validate(value)?;
    if let Some(resources) = value.get("resources") {
        ensure!(
            resources.as_object().is_some_and(|r| r
                .keys()
                .all(|k| matches!(k.as_str(), "cpu" | "memory_gib" | "disk_gib"))),
            "unsupported resource option"
        );
    }
    Ok(())
}

#[cfg(test)]
mod harness_contract_tests {
    use super::*;
    #[test]
    fn unknown_target_fields_are_rejected() {
        assert!(validate_target(&json!({"gpu":1})).is_err());
        assert!(
            validate_target(&json!({"mode":"connect","sandbox_id":"box","resources":{"cpu":1}}))
                .is_err()
        );
        assert!(validate_target(&json!({})).is_ok());
    }
    #[test]
    fn no_op_file_options_keep_step_identity() {
        let a:Submit=serde_json::from_value(json!({"session_id":"s","environment":{"mode":"connect","sandbox_id":"b"},"call":{"type":"files.write","path":"a","text":"a"}})).unwrap();
        let mut b = a.clone();
        b.call.file_options = Some(FileOptions::default());
        assert_eq!(a.fingerprint(), b.fingerprint());
    }
    #[test]
    fn reserved_environment_is_not_accepted() {
        assert!(!valid_envs(&BTreeMap::from([(
            "ASB_WORK_UID".into(),
            "0".into()
        )])));
        assert!(!valid_envs(&BTreeMap::from([(
            "BAD;KEY".into(),
            "v".into()
        )])));
        assert!(valid_envs(&BTreeMap::from([(
            "APP_VALUE".into(),
            "spaces ' $value\n".into()
        )])));
    }
}
