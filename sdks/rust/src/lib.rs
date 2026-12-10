use anyhow::{Context, Result, bail, ensure};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
use uuid::Uuid;
mod catalog;
mod runtime;
pub use runtime::{ChannelOpts, Terminal, TerminalChannel};
mod filesystem;
mod lifecycle;
mod services;
mod source;
mod stream;
pub use filesystem::{FilesystemOpts, WriteEntry};
pub use lifecycle::LifecycleTask;
pub use services::{ServiceOpts, ServiceResponse};
pub use source::WorkspaceSource;
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Label {
    pub key: String,
    pub value: String,
}
impl Label {
    pub fn new(k: &str, v: &str) -> Self {
        Self {
            key: k.into(),
            value: v.into(),
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct OutputSpec {
    pub path: String,
    pub required: bool,
}
impl OutputSpec {
    pub fn new(path: &str, required: bool) -> Self {
        Self {
            path: path.into(),
            required,
        }
    }
}
#[derive(Clone, Default)]
pub struct NetworkPolicy(Value);
impl NetworkPolicy {
    pub fn inherit() -> Self {
        Self(json!({"mode":"inherit"}))
    }
    pub fn deny() -> Self {
        Self(json!({"mode":"deny"}))
    }
    pub fn allowlist(v: &[&str]) -> Self {
        Self(json!({"mode":"allowlist","hosts":v}))
    }
}
#[derive(Clone, Default)]
pub struct Options {
    fields: serde_json::Map<String, Value>,
    key: Option<String>,
    source: Option<WorkspaceSource>,
}
pub type SandboxSpec = Options;
macro_rules! string_field {
    ($field:ident) => {
        pub fn $field(mut self, v: impl Into<String>) -> Self {
            self.fields
                .insert(stringify!($field).into(), json!(v.into()));
            self
        }
    };
}
impl Options {
    pub fn initialization(mut self, commands: Vec<Vec<String>>, timeout: Duration) -> Self {
        self.fields.insert("initialization".into(),json!({"commands":commands.into_iter().map(|argv|json!({"type":"exec","argv":argv})).collect::<Vec<_>>(),"timeout_ms":timeout.as_millis()as u64}));
        self
    }
    pub fn workspace_volume(mut self, id: &str, read_only: bool) -> Self {
        self.fields.insert(
            "workspace_volume".into(),
            json!({"id":id,"read_only":read_only}),
        );
        self
    }
    string_field!(name);
    string_field!(manager_id);
    string_field!(node_id);
    string_field!(runtime);
    string_field!(host);
    string_field!(credential_ref);
    string_field!(trust_ref);
    pub fn idempotency_key(mut self, k: impl Into<String>) -> Self {
        self.key = Some(k.into());
        self
    }
    pub fn image(mut self, v: impl Into<String>) -> Self {
        self.fields
            .insert("artifact".into(), json!({"kind":"image","ref":v.into()}));
        self
    }
    pub fn template_id(mut self, v: impl Into<String>) -> Self {
        self.fields
            .insert("artifact".into(), json!({"kind":"template","ref":v.into()}));
        self
    }
    pub fn ttl_minutes(mut self, n: u32) -> Self {
        self.fields.insert("ttl_minutes".into(), json!(n));
        self
    }
    fn size(mut self, k: &str, n: f64) -> Self {
        self.fields.entry("resources").or_insert_with(|| json!({}))[k] = json!(n);
        self
    }
    pub fn cpu(self, n: impl Into<f64>) -> Self {
        self.size("cpu", n.into())
    }
    pub fn memory_gib(self, n: impl Into<f64>) -> Self {
        self.size("memory_gib", n.into())
    }
    pub fn disk_gib(self, n: impl Into<f64>) -> Self {
        self.size("disk_gib", n.into())
    }
    pub fn envs(mut self, v: HashMap<String, String>) -> Self {
        self.fields.insert("envs".into(), json!(v));
        self
    }
    pub fn metadata(mut self, m: HashMap<String, String>) -> Self {
        self.fields.insert("metadata".into(), json!(m));
        self
    }
    pub fn network(mut self, p: NetworkPolicy) -> Self {
        self.fields.insert("network".into(), p.0);
        self
    }
    pub fn use_project_defaults(self, _: bool) -> Self {
        self
    }
    pub fn workspace_source(mut self, source: WorkspaceSource) -> Self {
        self.source = Some(source);
        self
    }
}
#[derive(Clone, Default)]
pub struct RunCommandOpts {
    params: Value,
    call: Value,
    key: Option<String>,
    trace: Option<String>,
    wait: Option<Duration>,
}
pub type FileWriteOpts = RunCommandOpts;
impl RunCommandOpts {
    pub fn envs(mut self, v: HashMap<String, String>) -> Self {
        self.call["envs"] = json!(v);
        self
    }
    pub fn background(mut self, b: bool) -> Self {
        self.call["background"] = json!(b);
        self
    }
    pub fn labels(mut self, labels: Vec<Label>) -> Self {
        self.call["labels"] = json!(labels);
        self
    }
    pub fn working_directory(mut self, s: impl Into<String>) -> Self {
        self.call["cwd"] = json!(s.into());
        self
    }
    pub fn timeout(mut self, d: Duration) -> Self {
        self.params["run_timeout_ms"] = json!(d.as_millis() as u64);
        self
    }
    pub fn queue_timeout(mut self, d: Duration) -> Self {
        self.params["wait_timeout_ms"] = json!(d.as_millis() as u64);
        self
    }
    pub fn client_wait_timeout(mut self, d: Duration) -> Self {
        self.wait = Some(d);
        self
    }
    pub fn outputs(mut self, v: Vec<OutputSpec>) -> Self {
        self.params["outputs"] = json!(v);
        self
    }
    pub fn required_evidence(mut self, v: &[&str]) -> Self {
        self.params["required_evidence"] = json!(v);
        self
    }
    pub fn network(mut self, p: NetworkPolicy) -> Self {
        self.params["network"] = p.0;
        self
    }
    pub fn idempotency_key(mut self, k: impl Into<String>) -> Self {
        self.key = Some(k.into());
        self
    }
    pub fn traceparent(mut self, k: impl Into<String>) -> Self {
        self.trace = Some(k.into());
        self
    }
}
#[derive(Default)]
pub struct RunOnceOpts {
    env: Options,
    opts: RunCommandOpts,
}
impl RunOnceOpts {
    pub fn environment(mut self, e: Options) -> Self {
        self.env = e;
        self
    }
    pub fn command(mut self, c: RunCommandOpts) -> Self {
        self.opts = c;
        self
    }
}
#[derive(Default)]
pub struct Builder {
    base: String,
    project: String,
    token: String,
}
impl Builder {
    pub fn base_url(mut self, s: impl Into<String>) -> Self {
        self.base = s.into();
        self
    }
    pub fn project_id(mut self, s: impl Into<String>) -> Self {
        self.project = s.into();
        self
    }
    pub fn token(mut self, s: impl Into<String>) -> Self {
        self.token = s.into();
        self
    }
    pub fn build(self) -> Result<Client> {
        let mut u = url::Url::parse(&self.base)?;
        ensure!(
            matches!(u.scheme(), "http" | "https")
                && u.host_str().is_some()
                && u.password().is_none()
                && u.username().is_empty()
                && u.query().is_none()
                && u.fragment().is_none(),
            "invalid private Server URL"
        );
        u.path_segments_mut()
            .map_err(|_| anyhow::anyhow!("invalid base"))?
            .pop_if_empty()
            .extend(["projects", &self.project]);
        let mut http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(60));
        if let Ok(file) = std::env::var("SANDBOX_CA_FILE") {
            http =
                http.add_root_certificate(reqwest::Certificate::from_pem(&std::fs::read(file)?)?);
        }
        Ok(Client {
            root: u.to_string(),
            token: self.token,
            http: http.build()?,
        })
    }
}
#[derive(Clone)]
pub struct Client {
    root: String,
    token: String,
    http: reqwest::Client,
}
impl Client {
    pub fn receipts(&self) -> ReceiptReader<'_> {
        ReceiptReader(self)
    }
    pub fn sessions(&self) -> SessionReader<'_> {
        SessionReader(self)
    }
    pub fn builder() -> Builder {
        Builder::default()
    }
    pub fn session(&self, id: impl Into<String>) -> Session {
        Session {
            c: self.clone(),
            id: id.into(),
            labels: None,
        }
    }
    async fn raw(
        &self,
        m: Method,
        path: &str,
        b: Option<Value>,
        key: Option<&str>,
        trace: Option<&str>,
    ) -> Result<reqwest::Response> {
        let mut req = self
            .http
            .request(m, format!("{}{path}", self.root))
            .header("X-AgentSandbox-SDK", "Rust")
            .bearer_auth(&self.token);
        if let Some(b) = b {
            req = req.json(&b);
        }
        if let Some(k) = key {
            req = req.header("Idempotency-Key", k);
        }
        if let Some(t) = trace {
            req = req.header("traceparent", t);
        }
        let r = req.send().await?;
        if !r.status().is_success() {
            let status = r.status().as_u16();
            let v: Value = r.json().await.unwrap_or(Value::Null);
            return Err(ApiError {
                status,
                code: v["code"].as_str().unwrap_or("TransportError").into(),
                message: v["message"]["en"]
                    .as_str()
                    .unwrap_or("Request failed")
                    .into(),
            }
            .into());
        }
        Ok(r)
    }
    async fn get(&self, path: &str) -> Result<Value> {
        Ok(self
            .raw(Method::GET, path, None, None, None)
            .await?
            .json()
            .await?)
    }
    pub async fn by_key(&self, key: &str) -> Result<Value> {
        self.get(&format!("/operation-receipts/by-key?key={}", segment(key)))
            .await
    }
    pub async fn get_release(&self, id: &str) -> Result<Value> {
        Ok(self.get(&format!("/environments/{}", segment(id))).await?["release"].clone())
    }
}
fn segment(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect()
}
#[derive(Debug)]
pub struct ApiError {
    pub code: String,
    pub message: String,
    pub status: u16,
}
impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} {}", self.code, self.message)
    }
}
impl std::error::Error for ApiError {}
#[derive(Debug)]
pub struct ClientWaitTimeout {
    pub sandbox_id: Option<String>,
    pub operation_id: Option<String>,
    pub id: Option<String>,
    pub snapshot: Value,
}
impl std::fmt::Display for ClientWaitTimeout {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Local observation timed out / 本地观察超时")
    }
}
impl std::error::Error for ClientWaitTimeout {}
fn timed(box_id: Option<&str>, operation: Option<&str>, snapshot: Value) -> anyhow::Error {
    ClientWaitTimeout {
        sandbox_id: box_id.map(str::to_owned),
        operation_id: operation.map(str::to_owned),
        id: None,
        snapshot,
    }
    .into()
}
type Map = HashMap<String, Option<String>>;
#[derive(Clone)]
pub struct Session {
    c: Client,
    id: String,
    labels: Option<Vec<Label>>,
}
impl Session {
    pub fn with_labels(mut self, labels: Vec<Label>) -> Self {
        self.labels = Some(labels);
        self
    }
    async fn spec(&self, o: &Options, runtime: Option<&str>) -> Result<Value> {
        let mut v = json!(o.fields);
        v.as_object_mut().unwrap().remove("name");
        if let Some(r) = runtime {
            v["runtime"] = json!(r);
        }
        if let Some(runtime) = v["runtime"].as_str() {
            v["mode"] = json!(if matches!(runtime, "local" | "ssh") {
                "attach"
            } else {
                "create"
            });
        }
        if let Some(src) = &o.source {
            v["workspace_source"] = src.prepare(self).await?;
        }
        Ok(v)
    }
    async fn open(&self, o: Options, runtime: Option<&str>) -> Result<Workspace> {
        let spec = self.spec(&o, runtime).await?;
        let key = o.key.unwrap_or_else(|| Uuid::new_v4().to_string());
        let obj:Value=self.c.raw(Method::POST,"/environments",Some(json!({"name":o.fields.get("name").and_then(Value::as_str).unwrap_or(&self.id),"environment":spec,"session_id":self.id,"session_labels":self.labels})),Some(&key),None).await?.json().await?;
        let id = obj["sandbox_id"].as_str().context("missing sandbox ID")?;
        let end = Instant::now() + Duration::from_secs(120);
        let path = format!("/environments/{}", segment(id));
        loop {
            let e = self.c.get(&path).await?;
            match e["state"].as_str() {
                Some("running") => return Ok(Workspace::new(self, id)),
                Some("provisioning") => {}
                _ => bail!("environment unavailable"),
            };
            if Instant::now() >= end {
                return Err(timed(Some(id), None, e));
            }
            sleep().await;
        }
    }
    pub async fn create_container(&self, o: Options) -> Result<Workspace> {
        self.open(o, None).await
    }
    pub async fn create_vm(&self, mut o: Options) -> Result<Workspace> {
        o.fields.entry("runtime").or_insert(json!("firecracker"));
        self.open(o, None).await
    }
    pub async fn attach_local(&self, o: Options) -> Result<Workspace> {
        self.open(o, Some("local")).await
    }
    pub async fn attach_ssh(&self, o: Options) -> Result<Workspace> {
        self.open(o, Some("ssh")).await
    }
    pub async fn create_from_template(&self, o: Options) -> Result<Workspace> {
        self.open(o, None).await
    }
    pub async fn connect(&self, id: &str) -> Result<Workspace> {
        ensure!(
            self.c
                .get(&format!("/environments/{}", segment(id)))
                .await?["state"]
                .as_str()
                .is_some_and(|s| matches!(s, "running" | "paused")),
            "workspace unavailable"
        );
        Ok(Workspace::new(self, id))
    }
    pub async fn run_once(&self, argv: &[&str], o: RunOnceOpts) -> Result<Execution> {
        self.run(
            self.spec(&o.env, None).await?,
            json!({"type":"exec","argv":argv}),
            o.opts,
        )
        .await
    }
    async fn submit(&self, env: Value, mut call: Value, o: &RunCommandOpts) -> Result<Pending> {
        let mut body = if o.params.is_null() {
            json!({})
        } else {
            o.params.clone()
        };
        if let Some(map) = o.call.as_object() {
            call.as_object_mut().unwrap().extend(map.clone());
        }
        body["environment"] = env;
        body["session_id"] = json!(self.id);
        body["call"] = call;
        if let Some(l) = &self.labels {
            body["session_labels"] = json!(l);
        }
        let k = o.key.clone().unwrap_or_else(|| Uuid::new_v4().to_string());
        let v: Value = self
            .c
            .raw(
                Method::POST,
                "/operations",
                Some(body),
                Some(&k),
                o.trace.as_deref(),
            )
            .await?
            .json()
            .await?;
        Ok(Pending {
            c: self.c.clone(),
            id: v["operation_id"].as_str().context("operation ID")?.into(),
            sandbox_id: v["sandbox_id"].as_str().context("sandbox ID")?.into(),
        })
    }
    async fn run(&self, env: Value, call: Value, o: RunCommandOpts) -> Result<Execution> {
        let mut known = env["sandbox_id"].as_str().map(str::to_owned);
        let mut op = None;
        let limit = o.wait;
        let run = async {
            let h = self.submit(env, call, &o).await?;
            op = Some(h.id.clone());
            known = Some(h.sandbox_id.clone());
            h.wait().await
        };
        if let Some(d) = limit {
            match tokio::time::timeout(d, run).await {
                Ok(r) => r,
                Err(_) => Err(timed(known.as_deref(), op.as_deref(), Value::Null)),
            }
        } else {
            run.await
        }
    }
}
async fn sleep() {
    tokio::time::sleep(Duration::from_millis(150)).await
}
pub struct Pending {
    c: Client,
    pub id: String,
    pub sandbox_id: String,
}
impl Pending {
    pub async fn wait(&self) -> Result<Execution> {
        loop {
            let r = self
                .c
                .raw(
                    Method::GET,
                    &format!("/operations/{}/result", self.id),
                    None,
                    None,
                    None,
                )
                .await?;
            if r.status() != 202 {
                let v: Value = r.json().await?;
                return Ok(Execution::from_wire(&self.c, &self.id, v)?);
            }
            sleep().await;
        }
    }
}
pub struct Workspace {
    pub id: String,
    s: Session,
    closed: std::sync::atomic::AtomicBool,
}
impl Workspace {
    fn new(s: &Session, id: &str) -> Self {
        Self {
            id: id.into(),
            s: s.clone(),
            closed: false.into(),
        }
    }
    fn path(&self) -> String {
        format!("/environments/{}", segment(&self.id))
    }
    fn env(&self) -> Result<Value> {
        ensure!(
            !self.closed.load(std::sync::atomic::Ordering::SeqCst),
            "client closed"
        );
        Ok(json!({"mode":"connect","sandbox_id":self.id}))
    }
    pub fn commands(&self) -> Commands<'_> {
        Commands(self)
    }
    pub fn files(&self) -> Files<'_> {
        Files(self)
    }
    pub async fn close(&self) -> Result<()> {
        self.closed.store(true, std::sync::atomic::Ordering::SeqCst);
        Ok(())
    }
    pub async fn kill(&self) -> Result<Release> {
        let v = self
            .s
            .c
            .raw(Method::DELETE, &self.path(), None, None, None)
            .await?
            .json()
            .await?;
        Ok(Release {
            c: self.s.c.clone(),
            id: self.id.clone(),
            receipt: v,
        })
    }
    pub async fn destroy(&self) -> Result<Release> {
        struct Cleanup<'a>(&'a std::sync::atomic::AtomicBool);
        impl Drop for Cleanup<'_> {
            fn drop(&mut self) {
                self.0.store(true, std::sync::atomic::Ordering::SeqCst);
            }
        }
        let _cleanup = Cleanup(&self.closed);
        self.kill().await
    }
    pub async fn get_release(&self) -> Result<Value> {
        self.s.c.get_release(&self.id).await
    }
    pub async fn patch_metadata(&self, p: Map) -> Result<Value> {
        self.env()?;
        Ok(self
            .s
            .c
            .raw(
                Method::PATCH,
                &(self.path() + "/metadata"),
                Some(json!(p)),
                None,
                None,
            )
            .await?
            .json()
            .await?)
    }
}
pub struct Release {
    c: Client,
    id: String,
    pub receipt: Value,
}
impl Release {
    pub async fn wait(&self) -> Result<Value> {
        self.wait_for(Duration::from_secs(30)).await
    }
    pub async fn wait_for(&self, d: Duration) -> Result<Value> {
        let end = Instant::now() + d;
        let mut r = self.receipt.clone();
        while r["state"] != "confirmed" {
            r = tokio::time::timeout(
                end.saturating_duration_since(Instant::now()),
                self.c.get_release(&self.id),
            )
            .await
            .map_err(|_| timed(Some(&self.id), None, r.clone()))??;
            if r["state"] == "confirmed" {
                break;
            }
            if Instant::now() >= end {
                return Err(timed(Some(&self.id), None, r));
            }
            sleep().await;
        }
        Ok(r)
    }
}
pub struct Commands<'a>(&'a Workspace);
#[derive(Deserialize)]
pub struct Status {
    pub id: String,
    pub running: bool,
    pub exit_code: Option<i32>,
    pub content: String,
}
pub struct LogChunk {
    pub content: String,
    pub cursor: u64,
    pub has_more: bool,
}
impl Commands<'_> {
    pub async fn run(&self, argv: &[&str], opts: RunCommandOpts) -> Result<Execution> {
        self.0
            .s
            .run(self.0.env()?, json!({"type":"exec","argv":argv}), opts)
            .await
    }
    pub async fn submit(&self, argv: &[&str], opts: RunCommandOpts) -> Result<Pending> {
        self.0
            .s
            .submit(self.0.env()?, json!({"type":"exec","argv":argv}), &opts)
            .await
    }
    pub async fn run_in_session(
        &self,
        id: &str,
        command: &str,
        opts: RunCommandOpts,
    ) -> Result<Execution> {
        self.0
            .s
            .run(
                self.0.env()?,
                json!({"type":"shell.run","shell_session_id":id,"command":command}),
                opts,
            )
            .await
    }
    pub async fn create_session(&self, cwd: Option<&str>) -> Result<String> {
        self.0.env()?;
        let c = &self.0.s.c;
        let path = self.0.path() + "/shell-sessions";
        let v: Value = c
            .raw(
                Method::POST,
                &path,
                Some(json!({"cwd":cwd.unwrap_or("/workspace")})),
                None,
                None,
            )
            .await?
            .json()
            .await?;
        let id = v["session_id"].as_str().context("Shell ID")?;
        let end = Instant::now() + Duration::from_secs(30);
        loop {
            let r = c.get(&format!("{path}/{}", segment(id))).await?;
            match r["state"].as_str() {
                Some("open") => return Ok(id.into()),
                Some("opening") => {}
                _ => bail!("shell unavailable"),
            };
            if Instant::now() >= end {
                return Err(timed(Some(&self.0.id), None, r));
            }
            sleep().await;
        }
    }
    pub async fn delete_session(&self, id: &str) -> Result<()> {
        self.0
            .s
            .c
            .raw(
                Method::DELETE,
                &format!("{}/shell-sessions/{}", self.0.path(), segment(id)),
                None,
                None,
                None,
            )
            .await?;
        Ok(())
    }
    fn cmd(&self, id: &str) -> String {
        format!("{}/commands/{}", self.0.path(), segment(id))
    }
    pub async fn get_command_status(&self, id: &str) -> Result<Status> {
        Ok(serde_json::from_value(
            self.0.s.c.get(&(self.cmd(id) + "/status")).await?,
        )?)
    }
    pub async fn get_background_command_logs(&self, id: &str, cursor: u64) -> Result<LogChunk> {
        let r = self
            .0
            .s
            .c
            .raw(
                Method::GET,
                &(self.cmd(id) + &format!("/logs?cursor={cursor}")),
                None,
                None,
                None,
            )
            .await?;
        let cursor = r
            .headers()
            .get("execd-commands-tail-cursor")
            .context("cursor")?
            .to_str()?
            .parse()?;
        let has_more = r
            .headers()
            .get("x-command-has-more")
            .is_some_and(|v| v == "true");
        Ok(LogChunk {
            cursor,
            has_more,
            content: r.text().await?,
        })
    }
    pub async fn interrupt(&self, id: &str) -> Result<()> {
        self.0
            .s
            .c
            .raw(
                Method::POST,
                &(self.cmd(id) + "/interrupt"),
                Some(json!({})),
                None,
                None,
            )
            .await?;
        Ok(())
    }
}
pub struct Files<'a>(&'a Workspace);
impl Files<'_> {
    pub async fn write_text(
        &self,
        path: &str,
        text: &str,
        opts: FileWriteOpts,
    ) -> Result<Execution> {
        self.0
            .s
            .run(
                self.0.env()?,
                json!({"type":"files.write","path":filesystem::workspace_path(path,false)?,"text":text}),
                opts,
            )
            .await
    }
    pub async fn read_bytes(&self, path: &str) -> Result<Vec<u8>> {
        let mut out = Vec::new();
        self.read_chunks(path, |bytes| {
            out.extend(bytes);
            Ok(())
        })
        .await?;
        Ok(out)
    }
}
#[derive(Debug, Deserialize)]
pub struct Message {
    pub text: String,
}
#[derive(Debug, Deserialize)]
pub struct Logs {
    pub stdout: Vec<Message>,
    pub stderr: Vec<Message>,
}
pub struct Execution {
    pub id: Option<String>,
    pub operation_id: String,
    pub sandbox_id: String,
    pub exit_code: Option<i32>,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub background: bool,
    pub error: Option<Value>,
    pub logs: Logs,
    pub file: Value,
    pub http: Value,
    pub outputs: Outputs,
}
impl Execution {
    fn from_wire(c: &Client, op: &str, v: Value) -> Result<Self> {
        let s = |k: &str| v[k].as_str().map(str::to_string);
        Ok(Self {
            id: s("id"),
            operation_id: op.into(),
            sandbox_id: s("sandbox_id").context("sandbox ID")?,
            exit_code: v["exit_code"].as_i64().map(|n| n as i32),
            started_at: s("started_at"),
            finished_at: s("finished_at"),
            background: v["background"] == true,
            error: v["error"].as_object().map(|m| json!(m)),
            logs: serde_json::from_value(v["logs"].clone())?,
            file: v["file"].clone(),
            http: v["http"].clone(),
            outputs: Outputs {
                c: c.clone(),
                path: format!("/operations/{op}/outputs"),
            },
        })
    }
}
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct OutputFile {
    pub output_id: String,
    pub path: String,
    pub status: String,
    pub required: bool,
    pub sha256: Option<String>,
    pub size_bytes: Option<u64>,
    #[serde(rename = "reason_code")]
    pub reason: Option<String>,
}
#[derive(Debug, Serialize)]
pub struct OutputReport {
    pub state: String,
    pub settled: bool,
    pub files: Vec<OutputFile>,
}
pub struct Outputs {
    c: Client,
    path: String,
}
pub struct Download {
    pub download_status: String,
    pub file: OutputFile,
    pub bytes: Option<Vec<u8>>,
}
impl Outputs {
    pub async fn list(&self) -> Result<OutputReport> {
        let v = self.c.get(&self.path).await?;
        let files: Vec<OutputFile> = serde_json::from_value(v["items"].clone())?;
        Ok(OutputReport {
            state: v["status"].as_str().context("state")?.into(),
            settled: files
                .iter()
                .all(|f| !matches!(f.status.as_str(), "pending" | "staged")),
            files,
        })
    }
    pub async fn wait(&self) -> Result<OutputReport> {
        self.wait_for(Duration::from_secs(30)).await
    }
    pub async fn wait_for(&self, d: Duration) -> Result<OutputReport> {
        let end = Instant::now() + d;
        let mut last = Value::Null;
        loop {
            let r =
                tokio::time::timeout(end.saturating_duration_since(Instant::now()), self.list())
                    .await
                    .map_err(|_| timed(None, None, last.clone()))??;
            last = json!(r);
            if r.settled {
                return Ok(r);
            }
            if Instant::now() >= end {
                return Err(timed(None, None, json!(r)));
            }
            sleep().await;
        }
    }
    pub async fn download(&self, path: &str) -> Result<Download> {
        use sha2::Digest;
        let mut file = self
            .list()
            .await?
            .files
            .into_iter()
            .find(|v| v.path == path)
            .context("undeclared output")?;
        let mut state = "unavailable";
        let mut bytes = None;
        if file.status == "ready" {
            let r = self
                .c
                .raw(
                    Method::GET,
                    &format!("{}/{}/content", self.path, file.output_id),
                    None,
                    None,
                    None,
                )
                .await;
            match r {
                Ok(r) => {
                    let b = r.bytes().await?;
                    if Some(b.len() as u64) == file.size_bytes
                        && Some(hex::encode(sha2::Sha256::digest(&b))) == file.sha256
                    {
                        state = "downloaded";
                        bytes = Some(b.to_vec());
                    } else {
                        state = "failed";
                        file.reason = Some("integrity".into());
                    }
                }
                Err(e) => {
                    if e.downcast_ref::<ApiError>()
                        .is_some_and(|e| matches!(e.status, 401 | 403))
                    {
                        return Err(e);
                    }
                    state = "failed";
                    file.reason = Some("download_failed".into());
                }
            }
        }
        Ok(Download {
            file,
            bytes,
            download_status: state.into(),
        })
    }
}

pub struct ReceiptReader<'a>(&'a Client);
impl ReceiptReader<'_> {
    pub async fn by_key(&self, key: &str) -> Result<Value> {
        self.0.by_key(key).await
    }
}
pub struct SessionReader<'a>(&'a Client);
impl SessionReader<'_> {
    pub async fn timeline_page(&self, id: &str, limit: u32, cursor: Option<&str>) -> Result<Value> {
        self.0
            .get(&format!(
                "/sessions/{}/timeline?limit={limit}&cursor={}",
                segment(id),
                segment(cursor.unwrap_or(""))
            ))
            .await
    }
    pub async fn timeline(&self, id: &str) -> Result<Value> {
        self.0
            .get(&format!("/sessions/{}/timeline", segment(id)))
            .await
    }
}
