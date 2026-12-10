use crate::{base::*, dispatch::Identity};
use asb_protocol::{
    Dispatch,
    channels::{BridgeRequest, ChannelRequest},
};
use axum::{
    Extension, Json,
    extract::{Path, Request, State},
    http::HeaderMap,
    response::Response,
};
use serde_json::{Value, json};
use sqlx::Row;
use tokio_tungstenite::{
    WebSocketStream,
    tungstenite::{handshake::server::create_response, protocol::Role},
};
pub fn origin() -> Api<Option<url::Url>> {
    let Some(value) = std::env::var("ASB_DATA_PUBLIC_ORIGIN")
        .ok()
        .filter(|v| !v.is_empty())
    else {
        return Ok(None);
    };
    let u = url::Url::parse(&value).map_err(|_| Problem::bad())?;
    if !matches!(u.scheme(), "http" | "https")
        || u.host_str().is_none()
        || !u.username().is_empty()
        || u.password().is_some()
        || u.query().is_some()
        || u.fragment().is_some()
        || u.path() != "/"
    {
        return Err(Problem::bad());
    }
    Ok(Some(u))
}
pub async fn binding(a: &App, p: &str, id: &str) -> Api<(Dispatch, Value)> {
    let row=sqlx::query("SELECT e.*,m.report,m.enabled AS manager_enabled,m.heartbeat,p.config,p.enabled AS project_enabled FROM asb_env e JOIN asb_managers m ON m.id=e.manager AND m.revision=e.revision JOIN asb_projects p ON p.id=e.project WHERE e.project=$1 AND e.id=$2 AND NOT e.history_hidden").bind(p).bind(id).fetch_one(&a.db).await?;
    let config: Value = row.get("config");
    let manager: String = row.get("manager");
    let report: Value = row.get("report");
    if !row.get::<bool, _>("project_enabled")
        || !row.get::<bool, _>("manager_enabled")
        || !allowed(&config, &manager)
    {
        return Err(Problem::forbidden());
    }
    if row.get::<String, _>("state") != "running"
        || row.get::<chrono::DateTime<chrono::Utc>, _>("expires") <= chrono::Utc::now()
        || row
            .get::<Option<chrono::DateTime<chrono::Utc>>, _>("heartbeat")
            .is_none_or(|v| v < chrono::Utc::now() - chrono::Duration::seconds(30))
    {
        return Err(Problem::new(
            503,
            "EnvironmentNotReady",
            "Original environment is not ready",
            "原环境尚不可用",
        ));
    }
    if !has(&report, "native_stream") {
        return Err(Problem::unsupported());
    }
    Ok((
        Dispatch {
            task_id: asb_protocol::new_id(),
            generation: 0,
            kind: "data".into(),
            project: p.into(),
            sandbox: id.into(),
            manager,
            revision: row.get("revision"),
            native: row.get("native"),
            spec: row.get("spec"),
            operation: None,
            attempt: None,
            payload: Value::Null,
        },
        config,
    ))
}
pub async fn issue(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Api<Json<Value>> {
    scope(&a, &h, &p).await?;
    Ok(data(ticket(&a, &p, &id, &h, &v).await?))
}
pub async fn ticket(a: &App, p: &str, id: &str, h: &HeaderMap, v: &Value) -> Api<Value> {
    let mut origin = origin()?.ok_or_else(Problem::unsupported)?;
    let (d, _) = binding(a, p, id).await?;
    let sid = v["session_id"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| format!("service-{id}"));
    ident(&sid)?;
    let target = BridgeRequest {
        sandbox_id: id.into(),
        native_id: d.native.clone().ok_or_else(Problem::missing)?,
        kind: v["kind"].as_str().unwrap_or("tcp").into(),
        port: v["port"].as_u64().and_then(|p| u16::try_from(p).ok()),
        terminal_id: v["terminal_id"].as_str().map(str::to_owned),
        cursor: v["cursor"].as_u64().unwrap_or(0),
        read_only: v["read_only"].as_bool().unwrap_or(false),
    };
    target.validate().map_err(|_| Problem::bad())?;
    if target.cursor > i64::MAX as u64 || (target.kind == "tcp" && target.read_only) {
        return Err(Problem::bad());
    }
    if target.kind == "terminal" {
        let exists:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM asb_visible_ops WHERE project=$1 AND env=$2 AND native=$3 AND request->'call'->>'type'='terminal.open' AND state='running')").bind(p).bind(id).bind(&target.terminal_id).fetch_one(&a.db).await?;
        if !exists {
            return Err(Problem::missing());
        }
    }
    let labels: Option<Vec<asb_protocol::Label>> = if v["session_labels"].is_null() {
        None
    } else {
        Some(serde_json::from_value(v["session_labels"].clone()).map_err(|_| Problem::bad())?)
    };
    if labels.as_ref().is_some_and(|l| !asb_protocol::labels_ok(l)) {
        return Err(Problem::bad());
    }
    let call_labels: Vec<asb_protocol::Label> =
        serde_json::from_value(v.get("labels").cloned().unwrap_or(json!([])))
            .map_err(|_| Problem::bad())?;
    if !asb_protocol::labels_ok(&call_labels) {
        return Err(Problem::bad());
    }
    let sdk = h
        .get("x-agentsandbox-sdk")
        .and_then(|v| v.to_str().ok())
        .filter(|s| matches!(*s, "Python" | "Go" | "Rust" | "Node.js" | "Console"));
    let token = format!(
        "{}{}",
        asb_protocol::new_id().replace('-', ""),
        asb_protocol::new_id().replace('-', "")
    );
    let token = &token[..60];
    let hash = asb_protocol::digest(token);
    let trace = asb_protocol::trace(h.get("traceparent").and_then(|v| v.to_str().ok()))
        .map_err(|_| Problem::bad())?;
    let deadline = chrono::Utc::now() + chrono::Duration::minutes(15);
    let issued=sqlx::query("INSERT INTO asb_data_tickets(digest,project,env,manager,revision,native,session,kind,port,terminal,cursor,read_only,trace,labels,expires,credential_digest,call_labels,sdk) SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,least($15,e.expires),$16,$17,$18 FROM asb_env e WHERE e.id=$3 RETURNING expires").bind(hash).bind(p).bind(id).bind(&d.manager).bind(d.revision).bind(&target.native_id).bind(&sid).bind(&target.kind).bind(target.port.map(i32::from)).bind(&target.terminal_id).bind(target.cursor as i64).bind(target.read_only).bind(trace).bind(labels.map(|l|json!(l))).bind(deadline).bind(asb_protocol::digest(crate::base::token(h)?)).bind(json!(call_labels)).bind(sdk).fetch_one(&a.db).await?;
    let expiry: chrono::DateTime<chrono::Utc> = issued.get("expires");
    let mut browser_scripts = false;
    if target.kind == "tcp" {
        if let Some(domain) = std::env::var("ASB_DATA_DOMAIN")
            .ok()
            .filter(|s| !s.is_empty())
        {
            if !domain
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
            {
                return Err(Problem::bad());
            }
            origin
                .set_host(Some(&format!("{token}.{domain}")))
                .map_err(|_| Problem::bad())?;
            origin.set_path("/");
            browser_scripts = true;
        } else {
            origin.set_path(&format!("/r/{token}/"));
        }
    } else {
        origin.set_path(&format!("/connect/{token}"));
        let scheme = if matches!(origin.scheme(), "https" | "wss") {
            "wss"
        } else {
            "ws"
        };
        origin.set_scheme(scheme).map_err(|_| Problem::bad())?;
    }
    let mut connect = origin.clone();
    connect.set_path(&format!("/connect/{token}"));
    connect
        .set_scheme(if matches!(origin.scheme(), "https" | "wss") {
            "wss"
        } else {
            "ws"
        })
        .map_err(|_| Problem::bad())?;
    Ok(
        json!({"connect_url":connect.to_string(),"url":origin.to_string().trim_end_matches('/'),"headers":{},"ticket":token,"expires_at":expiry,"sandbox_id":id,"port":target.port,"kind":target.kind,"transport":"stream","websocket":true,"browser_scripts":browser_scripts,"read_only":target.read_only,"limits":{"max_frame_bytes":262144}}),
    )
}
pub struct Grant {
    pub dispatch: Dispatch,
    pub target: BridgeRequest,
    pub session: String,
    pub labels: Option<Value>,
    pub call_labels: Value,
    pub sdk: Option<String>,
    pub trace: Value,
    pub limit: usize,
    pub credential_digest: String,
}
pub async fn authorize(a: &App, token: &str) -> Api<Grant> {
    if token.len() != 60 || !token.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(Problem::forbidden());
    }
    let row = sqlx::query("SELECT * FROM asb_data_tickets WHERE digest=$1 AND expires>now()")
        .bind(asb_protocol::digest(token))
        .fetch_one(&a.db)
        .await?;
    let p: String = row.get("project");
    let id: String = row.get("env");
    let (d, cfg) = binding(a, &p, &id).await?;
    if d.manager != row.get::<String, _>("manager")
        || d.revision != row.get::<i64, _>("revision")
        || d.native.as_deref() != Some(row.get::<String, _>("native").as_str())
    {
        return Err(Problem::forbidden());
    }
    let credential_digest: String = row.get("credential_digest");
    if !credential_live(a, &p, &credential_digest).await? {
        return Err(Problem::forbidden());
    }
    let target = BridgeRequest {
        sandbox_id: id,
        native_id: d.native.clone().unwrap(),
        kind: row.get("kind"),
        port: row.get::<Option<i32>, _>("port").map(|n| n as u16),
        terminal_id: row.get("terminal"),
        cursor: row.get::<i64, _>("cursor") as u64,
        read_only: row.get("read_only"),
    };
    Ok(Grant {
        dispatch: d,
        target,
        credential_digest,
        session: row.get("session"),
        labels: row.get("labels"),
        call_labels: row.get("call_labels"),
        sdk: row.get("sdk"),
        trace: row.get("trace"),
        limit: cfg["stream_parallel"].as_u64().unwrap_or(32).clamp(1, 256) as usize,
    })
}
async fn peer(a: &App, manager: &str, identity: &Identity) -> Api<()> {
    let valid: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM asb_managers WHERE id=$1 AND fingerprint=$2 AND enabled)",
    )
    .bind(manager)
    .bind(&identity.0)
    .fetch_one(&a.db)
    .await?;
    if !valid {
        return Err(Problem::forbidden());
    }
    Ok(())
}
pub async fn poll(
    State(a): State<App>,
    Path(m): Path<String>,
    Extension(peer_id): Extension<Identity>,
) -> Api<Json<Value>> {
    peer(&a, &m, &peer_id).await?;
    Ok(data(json!({"channel":a.channels.next(&m).await})))
}
pub fn upgrade(mut request: Request) -> Api<(Response, hyper::upgrade::OnUpgrade)> {
    let mut handshake = axum::http::Request::builder()
        .method(request.method())
        .uri(request.uri())
        .body(())
        .map_err(|_| Problem::bad())?;
    *handshake.headers_mut() = request.headers().clone();
    let reply = create_response(&handshake).map_err(|_| Problem::bad())?;
    let future = hyper::upgrade::on(&mut request);
    let (parts, _) = reply.into_parts();
    Ok((
        Response::from_parts(parts, axum::body::Body::empty()),
        future,
    ))
}
pub async fn attach(
    State(a): State<App>,
    Path((m, id)): Path<(String, String)>,
    Extension(peer_id): Extension<Identity>,
    request: Request,
) -> Api<Response> {
    peer(&a, &m, &peer_id).await?;
    let nonce = request
        .headers()
        .get("x-asb-channel-nonce")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(Problem::forbidden)?
        .to_owned();
    let channel = a
        .channels
        .request(&m, &id, &nonce)
        .map_err(|_| Problem::forbidden())?;
    let current = binding(&a, &channel.dispatch.project, &channel.dispatch.sandbox)
        .await?
        .0;
    if current.revision != channel.dispatch.revision || current.native != channel.dispatch.native {
        return Err(Problem::forbidden());
    }
    let (response, upgrade) = upgrade(request)?;
    tokio::spawn(async move {
        if let Ok(io) = upgrade.await {
            let socket = WebSocketStream::from_raw_socket(
                hyper_util::rt::TokioIo::new(io),
                Role::Server,
                None,
            )
            .await;
            let _ = a.channels.attach(&m, &id, &nonce, socket);
        }
    });
    Ok(response)
}
pub async fn reject(
    State(a): State<App>,
    Path((m, id)): Path<(String, String)>,
    Extension(peer_id): Extension<Identity>,
    Json(v): Json<Value>,
) -> Api<Json<Value>> {
    peer(&a, &m, &peer_id).await?;
    a.channels
        .reject(&m, &id, v["nonce"].as_str().unwrap_or(""));
    Ok(data(json!({"ack":true})))
}
pub async fn open(a: &App, g: &Grant) -> Api<asb_transport::Io> {
    let request = ChannelRequest {
        channel_id: g.dispatch.task_id.clone(),
        nonce: asb_protocol::new_id(),
        dispatch: g.dispatch.clone(),
        target: g.target.clone(),
    };
    a.channels.open(request, g.limit).await.map_err(|e| {
        if e.downcast_ref::<crate::channel_hub::Capacity>().is_some() {
            return Problem::new(
                429,
                "DataChannelLimit",
                "Project or gateway data-channel capacity is exhausted",
                "项目或网关的数据通道容量已满",
            );
        }
        Problem::new(
            503,
            "DataChannelUnavailable",
            "Original Runner data channel is unavailable",
            "原 Runner 数据通道暂不可用",
        )
    })
}

pub async fn credential_live(a: &App, p: &str, digest: &str) -> Api<bool> {
    if digest == a.admin_hash {
        return Ok(true);
    }
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM asb_tokens WHERE digest=$1 AND project=$2 AND enabled)",
    )
    .bind(digest)
    .bind(p)
    .fetch_one(&a.db)
    .await?)
}
