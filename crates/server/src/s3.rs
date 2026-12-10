use crate::base::setting;
use anyhow::{Context, Result, ensure};
use hmac::{Hmac, Mac};
use reqwest::{Client, Method};
use sha2::Sha256;
fn sign(key: &[u8], data: &str) -> Vec<u8> {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC accepts any key length");
    mac.update(data.as_bytes());
    mac.finalize().into_bytes().to_vec()
}
pub struct Objects {
    client: Client,
    endpoint: url::Url,
    bucket: String,
    region: String,
    access: String,
    secret: String,
}
impl Objects {
    pub fn from_env() -> Result<Self> {
        let endpoint = url::Url::parse(&setting("ASB_S3_ENDPOINT")?)?;
        ensure!(
            matches!(endpoint.scheme(), "http" | "https")
                && endpoint.username().is_empty()
                && endpoint.password().is_none()
                && endpoint.query().is_none(),
            "invalid S3 endpoint"
        );
        let mut client = Client::builder()
            .timeout(std::time::Duration::from_secs(120))
            .redirect(reqwest::redirect::Policy::none());
        if let Ok(file) = std::env::var("ASB_S3_CA_FILE") {
            client =
                client.add_root_certificate(reqwest::Certificate::from_pem(&std::fs::read(file)?)?);
        }
        Ok(Self {
            client: client.build()?,
            endpoint,
            bucket: setting("ASB_S3_BUCKET")?,
            region: setting("ASB_S3_REGION").unwrap_or_else(|_| "us-east-1".into()),
            access: setting("ASB_S3_ACCESS_KEY")?,
            secret: setting("ASB_S3_SECRET_KEY")?,
        })
    }
    async fn request(&self, method: Method, key: &str, body: Vec<u8>) -> Result<Vec<u8>> {
        let mut url = self.endpoint.clone();
        {
            let mut parts = url
                .path_segments_mut()
                .map_err(|_| anyhow::anyhow!("invalid endpoint"))?;
            parts.pop_if_empty().push(&self.bucket);
            for p in key.split('/') {
                parts.push(p);
            }
        }
        let host = &url[url::Position::BeforeHost..url::Position::AfterPort];
        let instant = chrono::Utc::now();
        let date = instant.format("%Y%m%d").to_string();
        let time = instant.format("%Y%m%dT%H%M%SZ").to_string();
        let payload = asb_protocol::digest(&body);
        let signed = "host;x-amz-content-sha256;x-amz-date";
        let canonical = format!(
            "{}\n{}\n\nhost:{}\nx-amz-content-sha256:{}\nx-amz-date:{}\n\n{}\n{}",
            method,
            url.path(),
            host,
            payload,
            time,
            signed,
            payload
        );
        let scope = format!("{date}/{}/s3/aws4_request", self.region);
        let msg = format!(
            "AWS4-HMAC-SHA256\n{time}\n{scope}\n{}",
            asb_protocol::digest(canonical)
        );
        let day = sign(format!("AWS4{}", self.secret).as_bytes(), &date);
        let region = sign(&day, &self.region);
        let signing = sign(&sign(&region, "s3"), "aws4_request");
        let auth = format!(
            "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={signed}, Signature={}",
            self.access,
            hex::encode(sign(&signing, &msg))
        );
        let res = self
            .client
            .request(method, url)
            .header("x-amz-content-sha256", payload)
            .header("x-amz-date", time)
            .header("authorization", auth)
            .body(body)
            .send()
            .await?;
        Ok(res
            .error_for_status()
            .context("object request")?
            .bytes()
            .await?
            .to_vec())
    }
    pub async fn put(&self, key: &str, data: Vec<u8>) -> Result<()> {
        self.request(Method::PUT, key, data).await?;
        Ok(())
    }
    pub async fn get(&self, key: &str) -> Result<Vec<u8>> {
        self.request(Method::GET, key, vec![]).await
    }
    pub async fn delete(&self, key: &str) -> Result<()> {
        self.request(Method::DELETE, key, vec![]).await?;
        Ok(())
    }
    pub async fn ready(&self) -> Result<()> {
        self.request(Method::HEAD, "", vec![]).await?;
        Ok(())
    }
}
