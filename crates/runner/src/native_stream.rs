use crate::{Runner, config, hosts, kubernetes::Kubernetes, vms};
use anyhow::{Context, Result, bail, ensure};
use asb_protocol::{Dispatch, channels::BridgeRequest};
use asb_transport::Io;
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{path::PathBuf, process::Stdio};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
pub fn process(mut command: tokio::process::Command) -> Result<Io> {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let (mut stdin, mut stdout, mut stderr) = (
        child.stdin.take().unwrap(),
        child.stdout.take().unwrap(),
        child.stderr.take().unwrap(),
    );
    let (io, pipe) = tokio::io::duplex(65536);
    let (mut reader, mut writer) = tokio::io::split(pipe);
    tokio::spawn(async move {
        let outgoing = async {
            let _ = tokio::io::copy(&mut reader, &mut stdin).await;
            let _ = stdin.shutdown().await;
        };
        let incoming = async {
            let _ = tokio::io::copy(&mut stdout, &mut writer).await;
            let _ = writer.shutdown().await;
        };
        let error = async {
            let mut buffer = [0; 1024];
            while let Ok(n) = stderr.read(&mut buffer).await {
                if n == 0 {
                    break;
                }
            }
        };
        tokio::select! {_=async{tokio::join!(incoming,error);}=>{},_=outgoing=>{}}
        let _ = child.kill().await;
        let _ = child.wait().await;
    });
    Ok(Box::new(io))
}
impl Runner {
    pub(crate) async fn open_stream(&self, d: &Dispatch, q: &BridgeRequest) -> Result<Io> {
        q.validate()?;
        ensure!(
            q.sandbox_id == d.sandbox && Some(q.native_id.as_str()) == d.native.as_deref(),
            "stream binding mismatch"
        );
        let binding = config::read(&self.c.dir(&d.sandbox)?.join("binding"))?;
        ensure!(
            binding["manager"] == d.manager
                && binding["project"] == d.project
                && binding["revision"] == d.revision
                && binding["receipt"]["native"] == q.native_id,
            "original stream binding changed"
        );
        ensure!(
            self.allocation(d).await?.as_deref() == Some(&q.native_id),
            "original native object missing"
        );
        let encoded = STANDARD.encode(serde_json::to_vec(q)?);
        match self.c.kind.as_str() {
            "docker" => {
                self.docker
                    .as_ref()
                    .unwrap()
                    .stream(&self.c, d, &encoded)
                    .await
            }
            "kubernetes" => {
                let api = Kubernetes::new(&self.c);
                api.verify_stream_target(d).await?;
                let mut cmd = tokio::process::Command::new(
                    self.c.options["kubectl"].as_str().unwrap_or("kubectl"),
                );
                if let Some(path) = self.c.options["kubeconfig"].as_str() {
                    cmd.args(["--kubeconfig", path]);
                }
                if let Some(context) = self.c.options["context"].as_str() {
                    cmd.args(["--context", context]);
                }
                cmd.args([
                    "--namespace",
                    self.c.opt("namespace")?,
                    "exec",
                    "-i",
                    &format!("asb-{}", d.sandbox),
                    "-c",
                    "sandbox",
                    "--",
                    "/tools/guest",
                    "bridge64",
                    &encoded,
                ]);
                process(cmd)
            }
            "local" => {
                let mut cmd = tokio::process::Command::new(&self.c.guest_binary);
                cmd.args(["bridge64", &encoded])
                    .env("ASB_STATE", self.c.dir(&d.sandbox)?.join("guest"))
                    .env("ASB_WORKSPACE", hosts::local_work(&self.c, d)?);
                process(cmd)
            }
            "ssh" if self.c.options["resident"] == true => {
                ssh(&self.c, d, hosts::target(&self.c, d)?, &encoded)
            }
            "windows" => ssh(&self.c, d, &vms::windows_host(&self.c, d).await?, &encoded),
            "firecracker" => vms::fc_stream(&self.c, d, q).await,
            _ => bail!("resident stream executor unavailable"),
        }
    }
}
fn ssh(c: &config::Config, d: &Dispatch, host: &serde_json::Value, encoded: &str) -> Result<Io> {
    let guest = host["guest_path"]
        .as_str()
        .unwrap_or("/usr/local/bin/agentsandbox-guest");
    let remote = if c.kind == "windows" || c.options["guest_os"] == "windows" {
        ensure!(
            guest
                .chars()
                .all(|x| x.is_ascii_alphanumeric() || ":/\\._-".contains(x)),
            "invalid guest path"
        );
        format!("{guest} bridge64 {encoded}")
    } else {
        format!(
            "ASB_STATE={} ASB_WORKSPACE={} {} bridge64 {}",
            hosts::quote(&format!(
                "{}/{}",
                host["state_root"]
                    .as_str()
                    .unwrap_or("/var/lib/agentsandbox"),
                d.sandbox
            )),
            hosts::quote(host["workspace"].as_str().unwrap_or("/workspace")),
            hosts::quote(guest),
            encoded
        )
    };
    let mut cmd = tokio::process::Command::new(c.options["ssh"].as_str().unwrap_or("ssh"));
    cmd.args(hosts::ssh_args(host, &remote)?);
    process(cmd)
}
pub async fn docker_socket(c: &config::Config) -> Result<Io> {
    let endpoint = c.options["endpoint"]
        .as_str()
        .unwrap_or("unix:///var/run/docker.sock");
    if let Some(path) = endpoint.strip_prefix("unix://") {
        #[cfg(unix)]
        return Ok(Box::new(tokio::net::UnixStream::connect(path).await?));
        #[cfg(not(unix))]
        {
            let _ = path;
            bail!("Unix Docker stream requires Linux")
        }
    }
    let url = url::Url::parse(endpoint)?;
    ensure!(url.scheme() == "https", "Docker stream requires TLS");
    let host = url.host_str().context("Docker host")?;
    let socket =
        tokio::net::TcpStream::connect((host, url.port_or_known_default().context("port")?))
            .await?;
    let tls = asb_transport::tls::client(
        &PathBuf::from(c.opt("ca")?),
        &PathBuf::from(c.opt("client_cert")?),
        &PathBuf::from(c.opt("client_key")?),
    )?;
    Ok(Box::new(
        tokio_rustls::TlsConnector::from(std::sync::Arc::new(tls))
            .connect(
                rustls::pki_types::ServerName::try_from(host.to_owned())?,
                socket,
            )
            .await?,
    ))
}
pub async fn docker_hijack(mut socket: Io, exec: &str) -> Result<Io> {
    ensure!(asb_protocol::safe_id(exec), "invalid exec identity");
    let body = r#"{"Detach":false,"Tty":false}"#;
    socket.write_all(format!("POST /exec/{exec}/start HTTP/1.1\r\nHost: docker\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",body.len()).as_bytes()).await?;
    let mut buffered = BufReader::new(socket);
    let mut total = 0;
    loop {
        let mut line = String::new();
        buffered.read_line(&mut line).await?;
        total += line.len();
        ensure!(
            total <= 16384 && !line.is_empty(),
            "invalid Docker stream handshake"
        );
        if total == line.len() {
            ensure!(
                line.starts_with("HTTP/1.1 101") || line.starts_with("HTTP/1.1 200"),
                "Docker stream rejected"
            );
        }
        if line == "\r\n" {
            break;
        }
    }
    let (mut source, mut target) = tokio::io::split(buffered);
    let (io, pipe) = tokio::io::duplex(65536);
    let (mut input, mut output) = tokio::io::split(pipe);
    tokio::spawn(async move {
        let send = async {
            let _ = tokio::io::copy(&mut input, &mut target).await;
            let _ = target.shutdown().await;
        };
        let receive = async {
            loop {
                let mut h = [0u8; 8];
                if source.read_exact(&mut h).await.is_err() {
                    break;
                }
                let n = u32::from_be_bytes(h[4..8].try_into().unwrap()) as usize;
                if n > 16 * 1024 * 1024 || !matches!(h[0], 1 | 2) {
                    break;
                }
                let mut left = n;
                let mut b = [0; 32768];
                while left > 0 {
                    let size = left.min(b.len());
                    if source.read_exact(&mut b[..size]).await.is_err() {
                        return;
                    }
                    if h[0] == 1 && output.write_all(&b[..size]).await.is_err() {
                        return;
                    }
                    left -= size;
                }
            }
        };
        tokio::select! {_=send=>{},_=receive=>{}}
    });
    Ok(Box::new(io))
}
