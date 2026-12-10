use crate::Runner;
use anyhow::{Context, Result, ensure};
use asb_protocol::channels::ChannelRequest;
use serde_json::{Value, json};
use tokio_tungstenite::{
    Connector, connect_async_tls_with_config, tungstenite::client::IntoClientRequest,
};
impl Runner {
    pub(crate) async fn channels(self, revision: i64) {
        let slots = std::sync::Arc::new(tokio::sync::Semaphore::new(128));
        let mut streams = tokio::task::JoinSet::new();
        loop {
            while streams.try_join_next().is_some() {}
            let request = async {
                let v: Value = self
                    .client
                    .post(self.url("/channels"))
                    .send()
                    .await?
                    .error_for_status()?
                    .json()
                    .await?;
                if v["channel"].is_null() {
                    return Ok(None);
                }
                Ok::<_, anyhow::Error>(Some(serde_json::from_value::<ChannelRequest>(
                    v["channel"].clone(),
                )?))
            }
            .await;
            match request {
                Ok(Some(q)) => {
                    let runner = self.clone();
                    let slot = slots.clone().try_acquire_owned();
                    streams.spawn(async move {
                        let result = async {
                            let _slot = slot.context("Runner data channels full")?;
                            ensure!(q.dispatch.revision == revision, "manager revision changed");
                            runner.channel(&q).await
                        }
                        .await;
                        if result.is_err() {
                            let _ = runner
                                .client
                                .delete(runner.url(&format!("/channels/{}", q.channel_id)))
                                .json(&json!({"nonce":q.nonce}))
                                .send()
                                .await;
                        }
                    });
                }
                Ok(None) => {}
                Err(_) => tokio::time::sleep(std::time::Duration::from_secs(1)).await,
            }
        }
    }
    async fn channel(&self, q: &ChannelRequest) -> Result<()> {
        let mut io = tokio::time::timeout(
            std::time::Duration::from_secs(8),
            self.open_stream(&q.dispatch, &q.target),
        )
        .await??;
        let url = self
            .url(&format!("/channels/{}", q.channel_id))
            .replacen("https://", "wss://", 1);
        let mut request = url.into_client_request()?;
        request
            .headers_mut()
            .insert("x-asb-channel-nonce", q.nonce.parse()?);
        let tls = asb_transport::tls::client(&self.c.ca_file, &self.c.cert_file, &self.c.key_file)?;
        let config = tokio_tungstenite::tungstenite::protocol::WebSocketConfig::default()
            .max_message_size(Some(262144))
            .max_frame_size(Some(262144));
        let (socket, _) = connect_async_tls_with_config(
            request,
            Some(config),
            false,
            Some(Connector::Rustls(std::sync::Arc::new(tls))),
        )
        .await?;
        let (keep, revoked) = tokio::sync::watch::channel(false);
        let mut pipe = asb_transport::websocket_io(socket, revoked);
        let _ = tokio::io::copy_bidirectional(&mut io, &mut pipe).await;
        drop(keep);
        Ok(())
    }
}
