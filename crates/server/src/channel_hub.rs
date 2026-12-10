use anyhow::{Result, ensure};
use asb_protocol::channels::ChannelRequest;
use asb_transport::Io;
use std::{
    collections::{HashMap, VecDeque},
    pin::Pin,
    sync::{Arc, Mutex},
    task::{Context, Poll},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncWrite, ReadBuf},
    sync::{Notify, oneshot, watch},
};
struct Pending {
    request: ChannelRequest,
    ready: oneshot::Sender<Result<Io>>,
    revoked: watch::Sender<bool>,
    receiver: watch::Receiver<bool>,
}
#[derive(Default)]
struct State {
    pending: HashMap<String, Pending>,
    queues: HashMap<String, VecDeque<String>>,
    active: HashMap<String, Active>,
}
struct Active {
    project: String,
    manager: String,
    env: String,
    revision: i64,
    cancel: watch::Sender<bool>,
}
#[derive(Debug)]
pub struct Capacity;
impl std::fmt::Display for Capacity {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "data channel capacity exhausted")
    }
}
impl std::error::Error for Capacity {}
#[derive(Default)]
pub struct Hub {
    state: Mutex<State>,
    notify: Notify,
}
pub struct Lease {
    inner: Io,
    id: String,
    hub: Arc<Hub>,
}
impl Drop for Lease {
    fn drop(&mut self) {
        self.hub.remove(&self.id);
    }
}
impl AsyncRead for Lease {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_read(cx, buf)
    }
}
impl AsyncWrite for Lease {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.inner).poll_write(cx, buf)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}
struct Admission {
    hub: Arc<Hub>,
    id: String,
    attached: bool,
}
impl Drop for Admission {
    fn drop(&mut self) {
        if !self.attached {
            self.hub.remove(&self.id);
        }
    }
}
impl Hub {
    pub async fn open(self: &Arc<Self>, request: ChannelRequest, limit: usize) -> Result<Io> {
        let id = request.channel_id.clone();
        let (receiver, mut guard) = {
            let mut state = self.state.lock().unwrap();
            if state.pending.len() + state.active.len() >= 256 {
                return Err(Capacity.into());
            }
            let project = &request.dispatch.project;
            let count = state
                .pending
                .values()
                .filter(|p| &p.request.dispatch.project == project)
                .count()
                + state
                    .active
                    .values()
                    .filter(|a| &a.project == project)
                    .count();
            if count >= limit {
                return Err(Capacity.into());
            }
            let (tx, rx) = oneshot::channel();
            let (cancel, cancelled) = watch::channel(false);
            state
                .queues
                .entry(request.dispatch.manager.clone())
                .or_default()
                .push_back(id.clone());
            state.pending.insert(
                id.clone(),
                Pending {
                    request,
                    ready: tx,
                    revoked: cancel,
                    receiver: cancelled,
                },
            );
            (
                rx,
                Admission {
                    hub: self.clone(),
                    id: id.clone(),
                    attached: false,
                },
            )
        };
        self.notify.notify_waiters();
        let stream = tokio::time::timeout(Duration::from_secs(15), receiver)
            .await
            .map_err(|_| anyhow::anyhow!("Runner stream handshake timed out"))?
            .map_err(|_| anyhow::anyhow!("Runner stream cancelled"))??;
        guard.attached = true;
        Ok(Box::new(Lease {
            inner: stream,
            id,
            hub: self.clone(),
        }))
    }
    pub async fn next(&self, manager: &str) -> Option<ChannelRequest> {
        let until = tokio::time::Instant::now() + Duration::from_secs(20);
        loop {
            let notified = self.notify.notified();
            {
                let mut state = self.state.lock().unwrap();
                loop {
                    let id = state.queues.get_mut(manager).and_then(VecDeque::pop_front);
                    let Some(id) = id else { break };
                    if let Some(p) = state.pending.get(&id) {
                        return Some(p.request.clone());
                    }
                }
            }
            if tokio::time::timeout_at(until, notified).await.is_err() {
                return None;
            }
        }
    }
    pub fn request(&self, manager: &str, id: &str, nonce: &str) -> Result<ChannelRequest> {
        let state = self.state.lock().unwrap();
        let p = state
            .pending
            .get(id)
            .ok_or_else(|| anyhow::anyhow!("channel no longer pending"))?;
        ensure!(
            p.request.dispatch.manager == manager && p.request.nonce == nonce,
            "channel identity mismatch"
        );
        Ok(p.request.clone())
    }
    pub fn attach<S>(
        &self,
        manager: &str,
        id: &str,
        nonce: &str,
        ws: tokio_tungstenite::WebSocketStream<S>,
    ) -> Result<()>
    where
        S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    {
        self.request(manager, id, nonce)?;
        let mut state = self.state.lock().unwrap();
        let p = state
            .pending
            .remove(id)
            .ok_or_else(|| anyhow::anyhow!("channel cancelled"))?;
        let io = asb_transport::websocket_io(ws, p.receiver);
        let d = &p.request.dispatch;
        state.active.insert(
            id.to_owned(),
            Active {
                project: d.project.clone(),
                manager: d.manager.clone(),
                env: d.sandbox.clone(),
                revision: d.revision,
                cancel: p.revoked,
            },
        );
        if p.ready.send(Ok(Box::new(io))).is_err() {
            if let Some(a) = state.active.remove(id) {
                let _ = a.cancel.send(true);
            }
        }
        Ok(())
    }
    pub fn reject(&self, manager: &str, id: &str, nonce: &str) {
        if self.request(manager, id, nonce).is_ok() {
            let mut state = self.state.lock().unwrap();
            if let Some(p) = state.pending.remove(id) {
                let _ = p
                    .ready
                    .send(Err(anyhow::anyhow!("native stream unavailable")));
            }
        }
    }
    fn remove(&self, id: &str) {
        let mut state = self.state.lock().unwrap();
        if let Some(p) = state.pending.remove(id) {
            let manager = &p.request.dispatch.manager;
            if let Some(queue) = state.queues.get_mut(manager) {
                queue.retain(|queued| queued != id);
                if queue.is_empty() {
                    state.queues.remove(manager);
                }
            }
        }
        if let Some(a) = state.active.remove(id) {
            let _ = a.cancel.send(true);
        }
    }
    pub fn bindings(&self) -> Vec<(String, String, String, i64)> {
        let state = self.state.lock().unwrap();
        state
            .active
            .iter()
            .map(|(id, a)| (id.clone(), a.manager.clone(), a.env.clone(), a.revision))
            .collect()
    }
    pub fn revoke(&self, id: &str) {
        self.remove(id)
    }
}
