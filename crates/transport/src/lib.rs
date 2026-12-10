use anyhow::Result;
pub mod tls;
use futures_util::{SinkExt, StreamExt};
use std::{
    pin::Pin,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    task::{Context, Poll},
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, DuplexStream, ReadBuf},
    sync::watch,
};
use tokio_tungstenite::{WebSocketStream, tungstenite::Message};
pub trait Stream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Stream for T {}
pub type Io = Box<dyn Stream>;
#[derive(Default)]
pub struct Counters {
    pub received: AtomicU64,
    pub sent: AtomicU64,
}
pub struct Relay {
    io: DuplexStream,
    cancel: watch::Sender<bool>,
    pub counters: Arc<Counters>,
}
impl Drop for Relay {
    fn drop(&mut self) {
        let _ = self.cancel.send(true);
    }
}
impl AsyncRead for Relay {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.io).poll_read(cx, buf)
    }
}
impl AsyncWrite for Relay {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.io).poll_write(cx, buf)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.io).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.io).poll_shutdown(cx)
    }
}
pub fn websocket_io<S>(socket: WebSocketStream<S>, mut revoked: watch::Receiver<bool>) -> Relay
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let (io, bridge) = tokio::io::duplex(65536);
    let (cancel, mut stopped) = watch::channel(false);
    let counters = Arc::new(Counters::default());
    let count = counters.clone();
    tokio::spawn(async move {
        let (mut sink, mut source) = socket.split();
        let (mut input, mut output) = tokio::io::split(bridge);
        let (control, mut controls) = tokio::sync::mpsc::channel(8);
        let read = async {
            while let Some(frame) = source.next().await {
                match frame? {
                    Message::Binary(bytes) => {
                        count
                            .received
                            .fetch_add(bytes.len() as u64, Ordering::Relaxed);
                        output.write_all(&bytes).await?;
                    }
                    Message::Ping(bytes) => {
                        control.send(Message::Pong(bytes)).await.ok();
                    }
                    Message::Close(_) => break,
                    Message::Pong(_) => {}
                    _ => anyhow::bail!("binary data frames required"),
                }
            }
            Ok::<_, anyhow::Error>(())
        };
        let write = async {
            let mut bytes = [0; 32768];
            let mut pulse = tokio::time::interval(std::time::Duration::from_secs(10));
            loop {
                tokio::select! {
                 size=input.read(&mut bytes)=>{let n=size?;if n==0{break}sink.send(Message::Binary(bytes[..n].to_vec().into())).await?;count.sent.fetch_add(n as u64,Ordering::Relaxed);},
                 Some(frame)=controls.recv()=>sink.send(frame).await?,
                 _=pulse.tick()=>sink.send(Message::Ping(Vec::new().into())).await?,
                }
            }
            let _ = sink.close().await;
            Ok::<_, anyhow::Error>(())
        };
        tokio::select! {_=read=>{},_=write=>{},_=stopped.changed()=>{},_=revoked.changed()=>{}}
    });
    Relay {
        io,
        cancel,
        counters,
    }
}
pub async fn bridge(io: Io, socket: impl AsyncRead + AsyncWrite + Unpin) -> Result<(u64, u64)> {
    let mut io = io;
    let mut socket = socket;
    Ok(tokio::io::copy_bidirectional(&mut io, &mut socket).await?)
}
#[cfg(test)]
mod tests {
    use super::*;
    use tokio_tungstenite::tungstenite::protocol::Role;
    #[tokio::test]
    async fn binary_bridge_flushes_and_revokes_without_waiting_for_eof() {
        let (a, b) = tokio::io::duplex(1024);
        let left = WebSocketStream::from_raw_socket(a, Role::Client, None).await;
        let mut right = WebSocketStream::from_raw_socket(b, Role::Server, None).await;
        let (revoke, revoked) = watch::channel(false);
        let mut pipe = websocket_io(left, revoked);
        let bytes = b"binary\n\0\xffpartial";
        right
            .send(Message::Binary(bytes.to_vec().into()))
            .await
            .unwrap();
        let mut received = vec![0; bytes.len()];
        tokio::time::timeout(
            std::time::Duration::from_secs(1),
            pipe.read_exact(&mut received),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(received, bytes);
        pipe.write_all(bytes).await.unwrap();
        loop {
            if let Message::Binary(data) = right.next().await.unwrap().unwrap() {
                assert_eq!(data.as_ref(), bytes);
                break;
            }
        }
        revoke.send(true).unwrap();
        let mut b = [0; 1];
        assert_eq!(
            tokio::time::timeout(std::time::Duration::from_secs(1), pipe.read(&mut b))
                .await
                .unwrap()
                .unwrap(),
            0
        );
    }
}
