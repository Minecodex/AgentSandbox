use crate::*;
use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::{
    Connector, MaybeTlsStream, WebSocketStream, connect_async_tls_with_config, tungstenite::Message,
};
#[derive(Default)]
pub struct ChannelOpts {
    pub labels: Vec<Label>,
    pub traceparent: Option<String>,
}
pub struct Terminal {
    pub id: String,
    pub operation_id: String,
    c: Client,
    env: String,
    session: String,
    labels: Option<Vec<Label>>,
}
pub struct TerminalChannel {
    pub cursor: u64,
    socket: WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>,
    pending: Vec<u8>,
}
impl Client {
    pub async fn delete_prewarm(&self, id: &str) -> Result<()> {
        self.raw(
            Method::DELETE,
            &format!("/prewarm/{}", segment(id)),
            None,
            None,
            None,
        )
        .await?;
        Ok(())
    }

    pub async fn create_volume(
        &self,
        name: &str,
        manager_id: &str,
        capacity_gib: f64,
        key: &str,
    ) -> Result<Value> {
        Ok(self
            .raw(
                Method::POST,
                "/volumes",
                Some(json!({"name":name,"manager_id":manager_id,"capacity_gib":capacity_gib})),
                Some(key),
                None,
            )
            .await?
            .json()
            .await?)
    }
    pub async fn list_volumes(&self) -> Result<Value> {
        self.get("/volumes").await
    }
    pub async fn get_volume(&self, id: &str) -> Result<Value> {
        self.get(&format!("/volumes/{}", segment(id))).await
    }
    pub async fn delete_volume(&self, id: &str) -> Result<Value> {
        Ok(self
            .raw(
                Method::DELETE,
                &format!("/volumes/{}", segment(id)),
                None,
                None,
                None,
            )
            .await?
            .json()
            .await?)
    }
    pub async fn configure_prewarm(&self, config: Value) -> Result<Value> {
        Ok(self
            .raw(Method::POST, "/prewarm", Some(config), None, None)
            .await?
            .json()
            .await?)
    }
    pub async fn list_prewarm(&self) -> Result<Value> {
        self.get("/prewarm").await
    }
}
impl Session {
    pub async fn acquire_warm(
        &self,
        config: &str,
        name: &str,
        metadata: HashMap<String, String>,
        key: &str,
    ) -> Result<Workspace> {
        let v: Value = self
            .c
            .raw(
                Method::POST,
                &format!("/prewarm/{}/acquire", segment(config)),
                Some(json!({"name":name,"metadata":metadata,"session_id":self.id,"session_labels":self.labels})),
                Some(key),
                None,
            )
            .await?
            .json()
            .await?;
        Ok(Workspace::new(
            self,
            v["sandbox_id"].as_str().context("warm sandbox identity")?,
        ))
    }
}
impl Workspace {
    pub async fn open_channel(&self, port: u16) -> Result<Value> {
        self.open_channel_with(port, ChannelOpts::default()).await
    }
    pub async fn open_channel_with(&self, port: u16, opts: ChannelOpts) -> Result<Value> {
        self.env()?;
        Ok(self
            .s
            .c
            .raw(
                Method::POST,
                &(self.path() + "/channels"),
                Some(json!({"port":port,"session_id":self.s.id,"session_labels":self.s.labels,"labels":opts.labels})),
                None,
                opts.traceparent.as_deref(),
            )
            .await?
            .json()
            .await?)
    }
    pub async fn open_terminal(
        &self,
        argv: Option<Vec<String>>,
        opts: RunCommandOpts,
    ) -> Result<Terminal> {
        let execution = self
            .s
            .run(
                self.env()?,
                json!({"type":"terminal.open","argv":argv}),
                opts.background(true),
            )
            .await?;
        Ok(self.terminal(
            execution.id.as_deref().context("terminal command ID")?,
            &execution.operation_id,
        ))
    }
    pub fn terminal(&self, id: &str, operation_id: &str) -> Terminal {
        Terminal {
            id: id.into(),
            operation_id: operation_id.into(),
            c: self.s.c.clone(),
            env: self.id.clone(),
            session: self.s.id.clone(),
            labels: self.s.labels.clone(),
        }
    }
    pub async fn connect_service(
        &self,
        port: u16,
        path: &str,
    ) -> Result<WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>> {
        ensure!(
            path.starts_with('/') && !path.starts_with("//"),
            "invalid service path"
        );
        let v = self.open_channel(port).await?;
        let url = v["url"]
            .as_str()
            .context("endpoint")?
            .trim_end_matches('/')
            .replacen("http", "ws", 1)
            + path;
        let socket = data_socket(&url, 16 * 1024 * 1024).await?;
        Ok(socket)
    }
}
impl Terminal {
    pub async fn connect(&self, cursor: u64, read_only: bool) -> Result<TerminalChannel> {
        self.connect_with(cursor, read_only, ChannelOpts::default())
            .await
    }
    pub async fn connect_with(
        &self,
        cursor: u64,
        read_only: bool,
        opts: ChannelOpts,
    ) -> Result<TerminalChannel> {
        let v:Value=self.c.raw(Method::POST,&format!("/environments/{}/channels",segment(&self.env)),Some(json!({"kind":"terminal","terminal_id":self.id,"cursor":cursor,"read_only":read_only,"session_id":self.session,"session_labels":self.labels,"labels":opts.labels})),None,opts.traceparent.as_deref()).await?.json().await?;
        let socket = data_socket(v["url"].as_str().context("terminal URL")?, 262144).await?;
        Ok(TerminalChannel {
            cursor,
            socket,
            pending: vec![],
        })
    }
    pub async fn close(&self) -> Result<Value> {
        Ok(self
            .c
            .raw(
                Method::POST,
                &format!(
                    "/environments/{}/commands/{}/interrupt",
                    segment(&self.env),
                    segment(&self.id)
                ),
                Some(json!({})),
                None,
                None,
            )
            .await?
            .json()
            .await?)
    }
}
impl TerminalChannel {
    async fn send(&mut self, v: Value) -> Result<()> {
        self.socket
            .send(Message::Binary((v.to_string() + "\n").into_bytes().into()))
            .await?;
        Ok(())
    }
    pub async fn write(&mut self, bytes: &[u8]) -> Result<()> {
        use base64::Engine;
        ensure!(bytes.len() <= 32768, "terminal input limit");
        self.send(json!({"type":"input","data_base64":base64::engine::general_purpose::STANDARD.encode(bytes)})).await
    }
    pub async fn resize(&mut self, cols: u16, rows: u16) -> Result<()> {
        self.send(json!({"type":"resize","cols":cols,"rows":rows}))
            .await
    }
    pub async fn interrupt(&mut self) -> Result<()> {
        self.send(json!({"type":"interrupt"})).await
    }
    pub async fn next(&mut self) -> Result<Option<Value>> {
        loop {
            if let Some(i) = self.pending.iter().position(|b| *b == b'\n') {
                let mut bytes = self.pending.drain(..=i).collect::<Vec<_>>();
                bytes.pop();
                let v: Value = serde_json::from_slice(&bytes)?;
                match v["type"].as_str() {
                    Some("heartbeat") => continue,
                    Some("output") => self.cursor = v["next_cursor"].as_u64().context("cursor")?,
                    Some("gap") => self.cursor = v["cursor"].as_u64().context("cursor")?,
                    _ => {}
                }
                return Ok(Some(v));
            }
            let Some(frame) = self.socket.next().await else {
                return Ok(None);
            };
            match frame? {
                Message::Binary(bytes) => {
                    self.pending.extend(bytes);
                    ensure!(self.pending.len() <= 262144, "terminal frame limit");
                }
                Message::Close(_) => return Ok(None),
                Message::Ping(bytes) => self.socket.send(Message::Pong(bytes)).await?,
                Message::Pong(_) => {}
                _ => bail!("binary terminal frames required"),
            }
        }
    }
    pub async fn disconnect(&mut self) -> Result<()> {
        self.socket.close(None).await?;
        Ok(())
    }
}

async fn data_socket(
    url: &str,
    limit: usize,
) -> Result<WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>> {
    use rustls::pki_types::{CertificateDer, pem::PemObject};
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    if let Some(path) = std::env::var_os("SANDBOX_CA_FILE") {
        for cert in CertificateDer::pem_file_iter(std::path::Path::new(&path))? {
            roots.add(cert?)?;
        }
    }
    let tls = rustls::ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
    let config = tokio_tungstenite::tungstenite::protocol::WebSocketConfig::default()
        .max_message_size(Some(limit))
        .max_frame_size(Some(limit));
    let (socket, _) = tokio::time::timeout(
        Duration::from_secs(10),
        connect_async_tls_with_config(
            url,
            Some(config),
            false,
            Some(Connector::Rustls(std::sync::Arc::new(tls))),
        ),
    )
    .await??;
    Ok(socket)
}
