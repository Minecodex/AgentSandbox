use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct BridgeRequest {
    pub sandbox_id: String,
    pub native_id: String,
    pub kind: String,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub terminal_id: Option<String>,
    #[serde(default)]
    pub cursor: u64,
    #[serde(default)]
    pub read_only: bool,
}
impl BridgeRequest {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            crate::safe_id(&self.sandbox_id)
                && !self.native_id.is_empty()
                && self.native_id.len() <= 512,
            "invalid stream binding"
        );
        match self.kind.as_str() {
            "tcp" => ensure!(
                self.port.is_some_and(|p| p > 0) && self.terminal_id.is_none(),
                "invalid TCP target"
            ),
            "terminal" => ensure!(
                self.terminal_id.as_deref().is_some_and(crate::safe_id) && self.port.is_none(),
                "invalid terminal target"
            ),
            _ => anyhow::bail!("unsupported stream kind"),
        };
        Ok(())
    }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ChannelRequest {
    pub channel_id: String,
    pub nonce: String,
    pub dispatch: crate::Dispatch,
    pub target: BridgeRequest,
}
