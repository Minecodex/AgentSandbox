use crate::{Pending, Result};
use anyhow::{Context, ensure};
use futures_util::StreamExt;
use serde_json::Value;
impl Pending {
    pub async fn stream_output<F>(&self, cursor: u64, mut observe: F) -> Result<()>
    where
        F: FnMut(&str, &Value) -> Result<()>,
    {
        let r = self
            .c
            .http
            .get(format!("{}/operations/{}/output", self.c.root, self.id))
            .bearer_auth(&self.c.token)
            .header("Last-Event-ID", cursor)
            .send()
            .await?
            .error_for_status()?;
        let mut stream = r.bytes_stream();
        let mut buf = Vec::new();
        let mut kind = String::new();
        while let Some(chunk) = stream.next().await {
            buf.extend_from_slice(&chunk?);
            ensure!(buf.len() <= 1024 * 1024, "invalid output frame");
            while let Some(end) = buf.iter().position(|b| *b == b'\n') {
                let line = buf.drain(..=end).collect::<Vec<_>>();
                let s = std::str::from_utf8(&line)?.trim_end();
                if let Some(v) = s.strip_prefix("event:") {
                    kind = v.trim().into();
                }
                if let Some(v) = s.strip_prefix("data:") {
                    let value = serde_json::from_str(v.trim()).context("invalid stream event")?;
                    observe(&kind, &value)?;
                    if kind == "end" {
                        return Ok(());
                    }
                }
            }
        }
        anyhow::bail!("Output stream ended before its receipt / 输出流在回执前中断")
    }
}
