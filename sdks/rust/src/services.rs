use crate::*;
#[derive(Default)]
pub struct ServiceOpts {
    pub method: String,
    pub path: String,
    pub headers: HashMap<String, String>,
    pub body: Vec<u8>,
    pub timeout: Option<Duration>,
    pub command: RunCommandOpts,
}
impl Workspace {
    pub async fn get_endpoint(&self, port: u16) -> Result<Value> {
        self.env()?;
        let mut v: Value = self
            .s
            .c
            .raw(
                Method::GET,
                &format!("{}/endpoints/{port}", self.path()),
                None,
                None,
                None,
            )
            .await?
            .json()
            .await?;
        if v["transport"] == "stream" {
            return self.open_channel(port).await;
        }
        v["url"] = json!(format!("{}{}/services/{port}", self.s.c.root, self.path()));
        v["headers"] = json!({"Authorization":format!("Bearer {}",self.s.c.token),"X-ASB-Session-ID":self.s.id});
        Ok(v)
    }
    pub async fn request_service(&self, port: u16, opts: ServiceOpts) -> Result<ServiceResponse> {
        use base64::Engine;
        let result=self.s.run(self.env()?,json!({"type":"http.request","http":{"port":port,"method":if opts.method.is_empty(){"GET"}else{&opts.method},"path":if opts.path.is_empty(){"/"}else{&opts.path},"headers":opts.headers,"body_base64":base64::engine::general_purpose::STANDARD.encode(opts.body),"timeout_ms":opts.timeout.unwrap_or(Duration::from_secs(10)).as_millis()}}),opts.command).await?;
        Ok(ServiceResponse {
            status: result.http["status"].as_u64().context("HTTP status")? as u16,
            headers: serde_json::from_value(result.http["headers"].clone())?,
            body: base64::engine::general_purpose::STANDARD
                .decode(result.http["body_base64"].as_str().context("HTTP body")?)?,
            operation_id: result.operation_id,
        })
    }
}
pub struct ServiceResponse {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body: Vec<u8>,
    pub operation_id: String,
}
