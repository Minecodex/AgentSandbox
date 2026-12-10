use crate::{base::*, channels::Grant};
use asb_transport::Io;
use serde_json::{Value, json};
use std::{
    pin::Pin,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    task::{Context, Poll},
};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
#[derive(Default)]
struct Bytes {
    input: AtomicU64,
    output: AtomicU64,
}
pub struct Record {
    a: App,
    id: String,
    counts: Arc<Bytes>,
    stop: Option<tokio::sync::oneshot::Sender<()>>,
}
impl Record {
    pub async fn begin(a: &App, g: &Grant, path: &str, method: &str) -> Api<Self> {
        let id = asb_protocol::new_id();
        let p = &g.dispatch.project;
        let mut tx = transaction(a).await?;
        crate::retention::prepare(&mut tx, p, &g.session).await?;
        touch(&mut tx, p, &g.session, g.labels.clone()).await?;
        let session_labels: Value =
            sqlx::query_scalar("SELECT labels FROM asb_sessions WHERE project=$1 AND id=$2")
                .bind(p)
                .bind(&g.session)
                .fetch_one(&mut *tx)
                .await?;
        let parent = format!(
            "00-{}-{}-{}",
            g.trace["trace_id"].as_str().unwrap_or(""),
            g.trace["span_id"].as_str().unwrap_or(""),
            g.trace["trace_flags"].as_str().unwrap_or("01")
        );
        let trace = asb_protocol::trace(Some(&parent)).map_err(|_| Problem::bad())?;
        sqlx::query("INSERT INTO asb_data_access(id,project,session,env,kind,path,port,terminal,trace,method,labels,session_labels,sdk)VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)").bind(&id).bind(p).bind(&g.session).bind(&g.dispatch.sandbox).bind(&g.target.kind).bind(path).bind(g.target.port.map(i32::from)).bind(&g.target.terminal_id).bind(trace).bind(method).bind(&g.call_labels).bind(session_labels).bind(&g.sdk).execute(&mut *tx).await?;
        tx.commit().await?;
        let counts = Arc::new(Bytes::default());
        let count = counts.clone();
        let app = a.clone();
        let access = id.clone();
        let credential = g.credential_digest.clone();
        let project = g.dispatch.project.clone();
        let channel_id = g.dispatch.task_id.clone();
        let (stop, mut stopped) = tokio::sync::oneshot::channel();
        tokio::spawn(async move {
            loop {
                tokio::select! {_=tokio::time::sleep(std::time::Duration::from_secs(5))=>{},_=&mut stopped=>break}
                if !crate::channels::credential_live(&app, &project, &credential)
                    .await
                    .unwrap_or(false)
                {
                    let _=sqlx::query("UPDATE asb_data_access SET reason='CredentialRevoked' WHERE id=$1 AND ended IS NULL").bind(&access).execute(&app.db).await;
                    app.channels.revoke(&channel_id);
                    break;
                }
                let _=sqlx::query("UPDATE asb_data_access SET heartbeat=now(),bytes_in=$2,bytes_out=$3 WHERE id=$1 AND ended IS NULL").bind(&access).bind(count.input.load(Ordering::Relaxed)as i64).bind(count.output.load(Ordering::Relaxed)as i64).execute(&app.db).await;
                let _=sqlx::query("UPDATE asb_sessions SET touched=now() WHERE project=(SELECT project FROM asb_data_access WHERE id=$1)AND id=(SELECT session FROM asb_data_access WHERE id=$1)").bind(&access).execute(&app.db).await;
            }
        });
        Ok(Self {
            a: a.clone(),
            id,
            counts,
            stop: Some(stop),
        })
    }
    pub async fn status(&mut self, status: u16) {
        let _ = sqlx::query("UPDATE asb_data_access SET status=$2 WHERE id=$1")
            .bind(&self.id)
            .bind(i32::from(status))
            .execute(&self.a.db)
            .await;
    }
    pub fn attach(self, io: Io) -> Access {
        Access { io, record: self }
    }
    pub async fn failure(&mut self, problem: &Problem) {
        let _=sqlx::query("UPDATE asb_data_access SET status=coalesce(status,$2),reason=coalesce(reason,$3)WHERE id=$1").bind(&self.id).bind(i32::from(problem.status.as_u16())).bind(problem.code).execute(&self.a.db).await;
    }
    pub fn id(&self) -> &str {
        &self.id
    }
}
impl Drop for Record {
    fn drop(&mut self) {
        self.stop.take();
        let a = self.a.clone();
        let id = self.id.clone();
        let input = self.counts.input.load(Ordering::Relaxed) as i64;
        let output = self.counts.output.load(Ordering::Relaxed) as i64;
        tokio::spawn(async move {
            let _=sqlx::query("WITH ended AS(UPDATE asb_data_access SET ended=now(),heartbeat=now(),bytes_in=$2,bytes_out=$3,reason=coalesce(reason,'channel_closed') WHERE id=$1 RETURNING project,session)UPDATE asb_sessions s SET touched=now() FROM ended e WHERE s.project=e.project AND s.id=e.session").bind(id).bind(input).bind(output).execute(&a.db).await;
        });
    }
}
pub struct Access {
    io: Io,
    record: Record,
}
impl Access {
    pub async fn status(&mut self, status: u16) {
        self.record.status(status).await;
    }
}
impl AsyncRead for Access {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        let n = buf.filled().len();
        let poll = Pin::new(&mut self.io).poll_read(cx, buf);
        self.record
            .counts
            .output
            .fetch_add((buf.filled().len() - n) as u64, Ordering::Relaxed);
        poll
    }
}
impl AsyncWrite for Access {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        let poll = Pin::new(&mut self.io).poll_write(cx, buf);
        if let Poll::Ready(Ok(n)) = &poll {
            self.record
                .counts
                .input
                .fetch_add(*n as u64, Ordering::Relaxed);
        }
        poll
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.io).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.io).poll_shutdown(cx)
    }
}
pub async fn list(
    axum::extract::State(a): axum::extract::State<App>,
    axum::extract::Path((p, s)): axum::extract::Path<(String, String)>,
    h: axum::http::HeaderMap,
    axum::extract::Query(q): axum::extract::Query<std::collections::BTreeMap<String, String>>,
) -> Api<axum::Json<Value>> {
    scope(&a, &h, &p).await?;
    let page = crate::pages::Page::parse(&q)?;
    let mut items:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(d)-'heartbeat' FROM asb_data_access d JOIN asb_sessions s ON(s.project,s.id)=(d.project,d.session)WHERE d.project=$1 AND d.session=$2 AND(s.touched+interval '7 days'>now() OR asb_session_active(s.project,s.id))AND($3='' OR(d.started,d.id)>(SELECT started,id FROM asb_data_access WHERE id=$3))ORDER BY d.started,d.id LIMIT $4").bind(p).bind(s).bind(&page.cursor).bind(page.limit+1).fetch_all(&a.db).await?;
    let next = if items.len() > page.limit as usize {
        items.pop();
        items.last().map(|v| v["id"].clone())
    } else {
        None
    };
    Ok(data(json!({"items":items,"next_cursor":next})))
}
pub async fn maintain(a: App) {
    loop {
        for (id, manager, env, revision) in a.channels.bindings() {
            let valid:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM asb_env e JOIN asb_managers m ON m.id=e.manager JOIN asb_projects p ON p.id=e.project WHERE e.id=$1 AND e.manager=$2 AND e.revision=$3 AND m.revision=$3 AND e.state='running' AND e.expires>now()AND m.enabled AND p.enabled AND m.heartbeat>now()-interval '30 seconds' AND p.config->'manager_ids' ? m.id)").bind(&env).bind(manager).bind(revision).fetch_one(&a.db).await.unwrap_or(false);
            if !valid {
                a.channels.revoke(&id);
            }
        }
        let _ = sqlx::query("DELETE FROM asb_data_tickets WHERE expires<=now()")
            .execute(&a.db)
            .await;
        let _=sqlx::query("UPDATE asb_data_access SET ended=heartbeat,reason='gateway_disconnected' WHERE ended IS NULL AND heartbeat<now()-interval '30 seconds'").execute(&a.db).await;
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
    }
}
pub fn filters(sql: &mut crate::console_query::Sql, q: &crate::console_query::Filters) -> Api<()> {
    use crate::console_query::*;
    eq(sql, "d.project", val(q, "project"));
    eq(sql, "d.session", val(q, "session"));
    eq(sql, "e.manager", val(q, "manager"));
    eq(sql, "e.node", val(q, "node"));
    contains(
        sql,
        "concat(d.id,' ',d.session,' ',d.trace->>'trace_id',' ',d.kind,' ',d.method,' ',d.path,' ',d.terminal)",
        val(q, "q"),
    );
    contains(sql, TITLE, val(q, "title"));
    eq(sql, "d.trace->>'trace_id'", val(q, "trace_id"));
    for (key, column) in [("sessionTags", "s.labels")] {
        let value = labels(q, key)?;
        if value != json!([]) {
            sql.push(" AND ").push(column).push(" @> ").push_bind(value);
        }
    }
    let call_labels = labels(q, "callTags")?;
    if call_labels != json!([]) {
        sql.push(" AND d.labels @> ").push_bind(call_labels);
    }
    if val(q, "sdk") == "unknown" {
        sql.push(" AND d.sdk IS NULL");
    } else {
        eq(sql, "d.sdk", val(q, "sdk"));
    }
    if !val(q, "evidence").is_empty() {
        sql.push(" AND false");
    }
    match val(q, "state") {
        "running" => {
            sql.push(" AND d.ended IS NULL");
        }
        "failed" => {
            sql.push(" AND d.status>=400");
        }
        "succeeded" => {
            sql.push(" AND d.ended IS NOT NULL AND d.status<400");
        }
        "" => {}
        _ => {
            sql.push(" AND false");
        }
    }
    Ok(())
}
pub async fn admin_list(
    axum::extract::State(a): axum::extract::State<App>,
    h: axum::http::HeaderMap,
    axum::extract::Query(q): axum::extract::Query<crate::console_query::Filters>,
) -> Api<axum::Json<Value>> {
    admin(&a, &h)?;
    let page = crate::pages::Page::parse(&q)?;
    let mut sql = crate::console_query::Sql::new(
        "SELECT to_jsonb(d)||jsonb_build_object('session_labels',d.session_labels,'manager_id',e.manager) FROM asb_data_access d JOIN asb_env e ON e.id=d.env JOIN asb_sessions s ON(s.project,s.id)=(d.project,d.session)WHERE(s.touched+interval '7 days'>now() OR asb_session_active(s.project,s.id))",
    );
    filters(&mut sql, &q)?;
    if !page.cursor.is_empty() {
        sql.push(" AND(d.started,d.id)<(SELECT started,id FROM asb_data_access WHERE id=")
            .push_bind(page.cursor)
            .push(")");
    }
    sql.push(" ORDER BY d.started DESC,d.id DESC LIMIT ")
        .push_bind(page.limit + 1);
    let mut rows: Vec<Value> = sql.build_query_scalar().fetch_all(&a.db).await?;
    let next = if rows.len() > page.limit as usize {
        rows.pop();
        rows.last().map(|v| v["id"].clone())
    } else {
        None
    };
    Ok(data(json!({"items":rows,"next_cursor":next})))
}
