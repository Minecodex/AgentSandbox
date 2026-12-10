use crate::config::Config;
use anyhow::{Context, Result, bail, ensure};
use asb_protocol::Dispatch;
use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::{Client, Method, StatusCode};
use serde_json::{Value, json};
use std::{fs, time::Duration};
#[derive(Clone)]
pub struct Docker {
    client: Client,
    base: String,
}
#[derive(Debug)]
pub struct Rejected(pub String);
impl std::fmt::Display for Rejected {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Docker rejected creation: {}", self.0)
    }
}
impl std::error::Error for Rejected {}
impl Docker {
    pub(crate) async fn stream(
        &self,
        c: &Config,
        d: &Dispatch,
        encoded: &str,
    ) -> Result<asb_transport::Io> {
        let native = d.native.as_deref().context("native Docker identity")?;
        let object = self
            .value(Method::GET, &format!("/containers/{native}/json"), None)
            .await?;
        Self::check(&object, d)?;
        ensure!(
            object["State"]["Running"] == true && object["State"]["Paused"] != true,
            "container not available"
        );
        let exec=self.value(Method::POST,&format!("/containers/{native}/exec"),Some(json!({"AttachStdin":true,"AttachStdout":true,"AttachStderr":true,"Tty":false,"User":"0","Cmd":["/.asb-guest","bridge64",encoded]}))).await?;
        crate::native_stream::docker_hijack(
            crate::native_stream::docker_socket(c).await?,
            exec["Id"].as_str().context("stream exec identity")?,
        )
        .await
    }
    pub fn new(c: &Config) -> Result<Self> {
        let endpoint = c.options["endpoint"]
            .as_str()
            .unwrap_or("unix:///var/run/docker.sock");
        let mut http = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(40));
        let base = if let Some(socket) = endpoint.strip_prefix("unix://") {
            #[cfg(unix)]
            {
                http = http.unix_socket(std::path::PathBuf::from(socket));
                "http://localhost".to_owned()
            }
            #[cfg(not(unix))]
            {
                let _ = socket;
                bail!("Unix socket requires a Linux runner");
            }
        } else {
            ensure!(
                endpoint.starts_with("https://"),
                "remote Docker requires TLS"
            );
            let identity = [
                fs::read(c.opt("client_cert")?)?,
                b"\n".to_vec(),
                fs::read(c.opt("client_key")?)?,
            ]
            .concat();
            http = http
                .identity(reqwest::Identity::from_pem(&identity)?)
                .add_root_certificate(reqwest::Certificate::from_pem(&fs::read(c.opt("ca")?)?)?);
            endpoint.trim_end_matches('/').into()
        };
        Ok(Self {
            client: http.build()?,
            base,
        })
    }
    pub(crate) async fn http(
        &self,
        m: Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<reqwest::Response> {
        let mut req = self.client.request(m, format!("{}{}", self.base, path));
        if let Some(v) = body {
            req = req.json(&v);
        }
        Ok(req.send().await?)
    }
    pub(crate) async fn value(&self, m: Method, path: &str, b: Option<Value>) -> Result<Value> {
        let res = self.http(m, path, b).await?;
        let status = res.status();
        let text = res.text().await?;
        ensure!(
            status.is_success(),
            "Docker {}: {}",
            status,
            text.chars().take(400).collect::<String>()
        );
        if text.is_empty() {
            Ok(Value::Null)
        } else {
            Ok(serde_json::from_str(&text)?)
        }
    }
    pub async fn info(&self) -> Result<Value> {
        self.value(Method::GET, "/info", None).await
    }
    pub async fn probe_id(&self, d: &Dispatch) -> Result<Option<String>> {
        let Some(v) = self.lookup(&format!("asb-{}", d.sandbox)).await? else {
            return Ok(None);
        };
        Self::check(&v, d)?;
        Ok(v["Id"].as_str().map(str::to_owned))
    }
    async fn lookup(&self, id: &str) -> Result<Option<Value>> {
        ensure!(asb_protocol::safe_id(id), "invalid Docker ID");
        let res = self
            .http(Method::GET, &format!("/containers/{id}/json"), None)
            .await?;
        if res.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        Ok(Some(res.error_for_status()?.json().await?))
    }
    fn check(obj: &Value, d: &Dispatch) -> Result<()> {
        ensure!(
            obj["Config"]["Labels"]["agentsandbox.id"] == d.sandbox
                && obj["Config"]["Labels"]["agentsandbox.project"] == d.project
                && obj["Config"]["Labels"]["agentsandbox.manager"] == d.manager,
            "Docker ownership mismatch"
        );
        if let Some(id) = &d.native {
            ensure!(obj["Id"] == *id, "original container replaced");
        }
        Ok(())
    }
    async fn upload(
        &self,
        id: &str,
        path: &str,
        name: &str,
        bytes: &[u8],
        mode: u32,
    ) -> Result<()> {
        let data = tar_file(name, bytes, mode)?;
        let mut url = url::Url::parse(&format!("{}/containers/{id}/archive", self.base))?;
        url.query_pairs_mut().append_pair("path", path);
        self.client
            .put(url)
            .header("Content-Type", "application/x-tar")
            .body(data)
            .send()
            .await?
            .error_for_status()?;
        Ok(())
    }
    pub async fn create(&self, c: &Config, d: &Dispatch) -> Result<(String, String)> {
        self.verify_volume(d).await?;
        let name = format!("asb-{}", d.sandbox);
        let obj = match self.lookup(&name).await? {
            Some(o) => o,
            None => {
                let runtime = d.spec["runtime"].as_str().context("runtime")?;
                let image = d.spec["artifact"]["ref"].as_str().context("image")?;
                let mem = (d.spec["resources"]["memory_gib"]
                    .as_f64()
                    .context("memory")?
                    * 1073741824.) as i64;
                let mut hc = json!({"Memory":mem,"MemorySwap":mem,"NanoCpus":(d.spec["resources"]["cpu"].as_f64().context("cpu")?*1e9) as i64,"PidsLimit":256,"SecurityOpt":["no-new-privileges"],"CapDrop":["ALL"],"CapAdd":["SETUID","SETGID","CHOWN","KILL","DAC_OVERRIDE"]});
                if let Some(network) = c.options["network"].as_str() {
                    hc["NetworkMode"] = json!(network);
                }
                if d.spec["network"]["mode"] == "deny" {
                    hc["NetworkMode"] = json!("none");
                }
                if let Some(p) = c.options["cgroup_parent"].as_str() {
                    hc["CgroupParent"] = json!(p);
                }
                if runtime != "docker" {
                    hc["Runtime"] = json!(
                        c.options["handlers"][runtime]
                            .as_str()
                            .context("unconfigured runtime")?
                    );
                }
                if let Some(name) = d.spec["volume_binding"]["native"].as_str() {
                    hc["Mounts"] = json!([{"Type":"volume","Source":name,"Target":"/workspace","ReadOnly":d.spec["volume_binding"]["read_only"]==true,"VolumeOptions":{"NoCopy":true}}]);
                }
                let mut params = json!({"Image":image,"Entrypoint":["/.asb-guest","hold"],"Cmd":[],"User":"0:0","WorkingDir":"/","Env":[format!("ASB_BOX_ID={}",d.sandbox)],"Labels":{"agentsandbox.id":d.sandbox,"agentsandbox.project":d.project,"agentsandbox.manager":d.manager,"agentsandbox.owner":c.options["owner_tag"].as_str().unwrap_or(&c.id)},"HostConfig":hc});
                if d.spec["volume_binding"]["read_only"] == true {
                    params["Env"]
                        .as_array_mut()
                        .unwrap()
                        .push(json!("ASB_WORKSPACE_READONLY=true"));
                }
                let create_path = format!("/containers/create?name={name}");
                let mut res = self
                    .http(Method::POST, &create_path, Some(params.clone()))
                    .await?;
                if res.status() == StatusCode::NOT_FOUND && c.options["pull_images"] != false {
                    let mut u = url::Url::parse(&format!("{}/images/create", self.base))?;
                    u.query_pairs_mut().append_pair("fromImage", image);
                    self.client
                        .post(u)
                        .send()
                        .await?
                        .error_for_status()?
                        .bytes()
                        .await?;
                    res = self.http(Method::POST, &create_path, Some(params)).await?;
                }
                if !res.status().is_success() && res.status() != StatusCode::CONFLICT {
                    let status = res.status();
                    let msg = res.text().await?.chars().take(400).collect::<String>();
                    if status.is_client_error() {
                        return Err(Rejected(msg).into());
                    }
                    bail!("Docker create unconfirmed: {msg}");
                }
                self.lookup(&name).await?.context("creation unconfirmed")?
            }
        };
        Self::check(&obj, d)?;
        let id = obj["Id"]
            .as_str()
            .context("missing Docker identity")?
            .to_owned();
        if obj["State"]["Status"] == "created" {
            self.upload(&id, "/", ".asb-guest", &fs::read(&c.guest_binary)?, 0o555)
                .await?;
            self.value(Method::POST, &format!("/containers/{id}/start"), None)
                .await?;
        }
        self.rpc(&id, &json!({"action":"version"})).await?;
        Ok((
            id,
            self.info().await?["ID"]
                .as_str()
                .unwrap_or(&c.id)
                .to_owned(),
        ))
    }
    pub async fn rpc(&self, id: &str, v: &Value) -> Result<Value> {
        ensure!(asb_protocol::safe_id(id), "invalid Docker ID");
        let bytes = serde_json::to_vec(v)?;
        let args = if bytes.len() < 24000 {
            vec!["/.asb-guest".into(), "rpc64".into(), STANDARD.encode(bytes)]
        } else {
            let key = asb_protocol::new_id();
            self.upload(id, "/var/lib/agentsandbox", &key, &bytes, 0o600)
                .await?;
            vec!["/.asb-guest".into(), "rpc-file".into(), key]
        };
        let exec = self
            .value(
                Method::POST,
                &format!("/containers/{id}/exec"),
                Some(json!({"AttachStdout":true,"AttachStderr":true,"User":"0","Cmd":args})),
            )
            .await?;
        let exec = exec["Id"].as_str().context("no exec ID")?;
        let res = self
            .http(
                Method::POST,
                &format!("/exec/{exec}/start"),
                Some(json!({"Detach":false,"Tty":false})),
            )
            .await?
            .error_for_status()?
            .bytes()
            .await?;
        let (mut stdout, mut stderr) = (vec![], vec![]);
        let mut offset = 0;
        while offset < res.len() {
            ensure!(offset + 8 <= res.len(), "truncated Docker stream");
            let len = u32::from_be_bytes(res[offset + 4..offset + 8].try_into()?) as usize;
            ensure!(offset + 8 + len <= res.len(), "truncated Docker frame");
            let out = if res[offset] == 2 {
                &mut stderr
            } else {
                &mut stdout
            };
            out.extend_from_slice(&res[offset + 8..offset + 8 + len]);
            offset += len + 8;
        }
        ensure!(
            stderr.is_empty() || !stdout.is_empty(),
            "guest RPC: {}",
            String::from_utf8_lossy(&stderr)
                .chars()
                .take(300)
                .collect::<String>()
        );
        Ok(serde_json::from_slice(&stdout)?)
    }
    pub async fn release(&self, d: &Dispatch) -> Result<Value> {
        let id = d.native.as_deref().context("original Docker ID required")?;
        if let Some(obj) = self.lookup(id).await? {
            Self::check(&obj, d)?;
            self.value(
                Method::DELETE,
                &format!("/containers/{id}?force=true&v=true"),
                None,
            )
            .await?;
        }
        ensure!(
            self.lookup(id).await?.is_none(),
            "container deletion unconfirmed"
        );
        Ok(json!({"state":"deleted","native":id}))
    }
    pub async fn lifecycle(&self, d: &Dispatch) -> Result<Value> {
        let id = d.native.as_deref().context("original ID")?;
        Self::check(&self.lookup(id).await?.context("container missing")?, d)?;
        if d.kind == "snapshot" {
            let mut url = url::Url::parse(&format!("{}/commit", self.base))?;
            let tag = format!("asb-snapshot-{}", d.task_id);
            url.query_pairs_mut()
                .append_pair("container", id)
                .append_pair("repo", &tag)
                .append_pair("pause", "true");
            let v: Value = self
                .client
                .post(url)
                .send()
                .await?
                .error_for_status()?
                .json()
                .await?;
            return Ok(json!({"state":"snapshot","image":v["Id"],"native":id}));
        }
        let pause = d.kind == "pause";
        let obj = self.lookup(id).await?.context("container missing")?;
        if obj["State"]["Paused"] != pause {
            self.value(
                Method::POST,
                &format!(
                    "/containers/{id}/{}",
                    if pause { "pause" } else { "unpause" }
                ),
                None,
            )
            .await?;
        }
        Ok(json!({"state":if pause{"paused"}else{"running"},"native":id}))
    }
}
fn tar_file(name: &str, bytes: &[u8], mode: u32) -> Result<Vec<u8>> {
    ensure!(
        name.len() < 100 && !name.contains('/'),
        "invalid archive name"
    );
    let mut h = [0u8; 512];
    h[..name.len()].copy_from_slice(name.as_bytes());
    fn octal(dst: &mut [u8], value: u64) {
        let s = format!("{:0width$o}", value, width = dst.len() - 1);
        dst[..s.len()].copy_from_slice(s.as_bytes());
    }
    octal(&mut h[100..108], mode as u64);
    octal(&mut h[108..116], 0);
    octal(&mut h[116..124], 0);
    octal(&mut h[124..136], bytes.len() as u64);
    octal(&mut h[136..148], 0);
    h[148..156].fill(b' ');
    h[156] = b'0';
    h[257..263].copy_from_slice(b"ustar\0");
    h[263..265].copy_from_slice(b"00");
    let checksum = h.iter().map(|b| *b as u64).sum();
    octal(&mut h[148..155], checksum);
    h[154] = 0;
    let mut out = h.to_vec();
    out.extend_from_slice(bytes);
    out.resize(512 + bytes.len().div_ceil(512) * 512 + 1024, 0);
    Ok(out)
}
