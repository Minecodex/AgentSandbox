use crate::{base::*, channels, data_access::Record};
use axum::{
    Router,
    body::Body,
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode},
    response::Response,
};
use http_body_util::BodyExt;
use std::time::Duration;
use tokio_tungstenite::{WebSocketStream, tungstenite::protocol::Role};
fn target(request: &Request) -> Api<(String, String, bool)> {
    let path = request.uri().path();
    if let Some(rest) = path.strip_prefix("/connect/") {
        return Ok((rest.into(), "/".into(), true));
    }
    if let Some(rest) = path.strip_prefix("/r/") {
        let (token, path) = rest.split_once('/').unwrap_or((rest, ""));
        return Ok((token.into(), format!("/{path}"), false));
    }
    let host = request
        .headers()
        .get("host")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(':')
        .next()
        .unwrap_or("");
    let domain = std::env::var("ASB_DATA_DOMAIN").map_err(|_| Problem::forbidden())?;
    let token = host
        .strip_suffix(&format!(".{domain}"))
        .ok_or_else(Problem::forbidden)?;
    Ok((token.into(), path.into(), false))
}
fn strip(headers: &mut HeaderMap, upgrade: bool, isolated: bool) {
    let connection: Vec<String> = headers
        .get("connection")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(',')
        .map(|s| s.trim().to_lowercase())
        .collect();
    for key in connection {
        if key != "upgrade" {
            headers.remove(key);
        }
    }
    let keys: Vec<_> = headers.keys().cloned().collect();
    for key in keys {
        if matches!(
            key.as_str(),
            "proxy-authenticate"
                | "proxy-authorization"
                | "proxy-connection"
                | "keep-alive"
                | "te"
                | "trailer"
                | "transfer-encoding"
                | "authorization"
        ) || (!isolated
            && matches!(key.as_str(), "cookie" | "set-cookie" | "origin" | "referer"))
            || key.as_str().starts_with("x-asb-")
            || key.as_str().starts_with("x-agentsandbox-")
        {
            headers.remove(key);
        }
    }
    if !upgrade {
        headers.remove("upgrade");
        headers.insert("connection", HeaderValue::from_static("close"));
    }
}
async fn route(State(a): State<App>, mut request: Request) -> Api<Response> {
    let (token, mut path, raw) = target(&request)?;
    let grant = channels::authorize(&a, &token).await?;
    if let Some(query) = request.uri().query() {
        path.push('?');
        path.push_str(query);
    }
    if path.len() > 8192 || request.method() == Method::CONNECT {
        return Err(Problem::bad());
    }
    let mut record = Record::begin(
        &a,
        &grant,
        path.split('?').next().unwrap_or("/"),
        request.method().as_str(),
    )
    .await?;
    let access = record.id().to_owned();
    let native = match channels::open(&a, &grant).await {
        Ok(io) => io,
        Err(e) => {
            record.failure(&e).await;
            return Err(e);
        }
    };
    let mut io = record.attach(native);
    let expiry = sqlx::query_scalar::<_, chrono::DateTime<chrono::Utc>>(
        "SELECT expires FROM asb_data_tickets WHERE digest=$1",
    )
    .bind(asb_protocol::digest(&token))
    .fetch_one(&a.db)
    .await?;
    let remaining = (expiry - chrono::Utc::now())
        .to_std()
        .unwrap_or(Duration::ZERO);
    if raw {
        let (response, upgraded) = channels::upgrade(request)?;
        io.status(101).await;
        tokio::spawn(async move {
            let _ = tokio::time::timeout(remaining, async {
                if let Ok(io_client) = upgraded.await {
                    let cfg = tokio_tungstenite::tungstenite::protocol::WebSocketConfig::default()
                        .max_message_size(Some(262144))
                        .max_frame_size(Some(262144));
                    let socket = WebSocketStream::from_raw_socket(
                        hyper_util::rt::TokioIo::new(io_client),
                        Role::Server,
                        Some(cfg),
                    )
                    .await;
                    let (keep, revoked) = tokio::sync::watch::channel(false);
                    let mut pipe = asb_transport::websocket_io(socket, revoked);
                    let _ = tokio::io::copy_bidirectional(&mut io, &mut pipe).await;
                    drop(keep);
                }
            })
            .await;
        });
        return Ok(response);
    }
    if grant.target.kind != "tcp" {
        return Err(Problem::bad());
    }
    let isolated = !request.uri().path().starts_with("/r/");
    let websocket = request
        .headers()
        .get("upgrade")
        .is_some_and(|v| v.as_bytes().eq_ignore_ascii_case(b"websocket"));
    let downstream = if websocket {
        Some(hyper::upgrade::on(&mut request))
    } else {
        None
    };
    *request.uri_mut() = path.parse().map_err(|_| Problem::bad())?;
    strip(request.headers_mut(), websocket, isolated);
    request.headers_mut().insert(
        "host",
        format!("127.0.0.1:{}", grant.target.port.unwrap())
            .parse()
            .unwrap(),
    );
    let (mut sender, connection) = tokio::time::timeout(
        Duration::from_secs(10),
        hyper::client::conn::http1::handshake(hyper_util::rt::TokioIo::new(io)),
    )
    .await
    .map_err(|_| Problem::bad())?
    .map_err(|_| Problem::bad())?;
    tokio::spawn(async move {
        let _ = tokio::time::timeout(remaining, connection.with_upgrades()).await;
    });
    let reply = tokio::time::timeout(Duration::from_secs(30), sender.send_request(request)).await;
    let mut response = match reply {
        Ok(Ok(v)) => v,
        other => {
            let (status, reason) = if other.is_err() {
                (504, "ServiceHeadersTimeout")
            } else {
                (502, "ServiceUnavailable")
            };
            let _ = sqlx::query("UPDATE asb_data_access SET status=$2,reason=$3 WHERE id=$1")
                .bind(&access)
                .bind(status)
                .bind(reason)
                .execute(&a.db)
                .await;
            return Err(Problem::new(
                status as u16,
                reason,
                "Sandbox service request could not be completed",
                "沙箱服务请求未完成",
            ));
        }
    };
    let status = response.status();
    let _ = sqlx::query("UPDATE asb_data_access SET status=$2 WHERE id=$1")
        .bind(&access)
        .bind(i32::from(status.as_u16()))
        .execute(&a.db)
        .await;
    if status == StatusCode::SWITCHING_PROTOCOLS {
        let client = downstream.ok_or_else(Problem::bad)?;
        let upstream = hyper::upgrade::on(&mut response);
        tokio::spawn(async move {
            let _ = tokio::time::timeout(remaining, async {
                if let (Ok(c), Ok(s)) = tokio::join!(client, upstream) {
                    let _ = tokio::io::copy_bidirectional(
                        &mut hyper_util::rt::TokioIo::new(c),
                        &mut hyper_util::rt::TokioIo::new(s),
                    )
                    .await;
                }
            })
            .await;
        });
    }
    strip(response.headers_mut(), websocket, isolated);
    response
        .headers_mut()
        .insert("x-asb-access-id", access.parse().unwrap());
    response
        .headers_mut()
        .insert("referrer-policy", HeaderValue::from_static("no-referrer"));
    response
        .headers_mut()
        .insert("cache-control", HeaderValue::from_static("no-store"));
    if !isolated {
        response.headers_mut().insert(
            "content-security-policy",
            HeaderValue::from_static("sandbox; default-src 'none'; frame-ancestors 'none'"),
        );
        response.headers_mut().insert(
            "x-content-type-options",
            HeaderValue::from_static("nosniff"),
        );
    }
    let (parts, body) = response.into_parts();
    Ok(Response::from_parts(
        parts,
        Body::new(body.map_err(std::io::Error::other)),
    ))
}
pub async fn serve(a: App) -> anyhow::Result<()> {
    if let Some(public) = std::env::var("ASB_PUBLIC_ORIGIN")
        .ok()
        .and_then(|v| url::Url::parse(&v).ok())
    {
        anyhow::ensure!(
            channels::origin()
                .map_err(|_| anyhow::anyhow!("invalid data origin"))?
                .unwrap()
                .origin()
                != public.origin(),
            "data and console origins must differ"
        );
    }
    let watch = a.clone();
    tokio::spawn(crate::data_access::maintain(watch));
    let listener = tokio::net::TcpListener::bind(
        std::env::var("ASB_DATA_BIND").unwrap_or("0.0.0.0:8081".into()),
    )
    .await?;
    axum::serve(listener, Router::new().fallback(route).with_state(a)).await?;
    Ok(())
}
