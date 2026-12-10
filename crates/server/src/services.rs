use crate::{base::*, operations};
use axum::{
    Json,
    body::{Body, to_bytes},
    extract::{Path, Request, State},
    http::{HeaderMap, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use sqlx::Row;
use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};
async fn check(a: &App, p: &str, id: &str, port: u16) -> Api<()> {
    if port == 0 {
        return Err(Problem::bad());
    }
    crate::environments::read(a, p, id).await?;
    let r=sqlx::query("SELECT m.report,p.config,e.manager FROM asb_env e JOIN asb_managers m ON m.id=e.manager AND m.revision=e.revision JOIN asb_projects p ON p.id=e.project WHERE e.id=$1 AND e.project=$2 AND e.state='running' AND e.expires>now() AND m.enabled AND m.heartbeat>now()-interval '30 seconds'").bind(id).bind(p).fetch_one(&a.db).await?;
    if !allowed(&r.get("config"), r.get("manager")) {
        return Err(Problem::forbidden());
    }
    if !has(&r.get("report"), "http_service") {
        return Err(Problem::unsupported());
    }
    Ok(())
}
pub async fn endpoint(
    State(a): State<App>,
    Path((p, id, port)): Path<(String, String, u16)>,
    h: HeaderMap,
) -> Api<Json<Value>> {
    scope(&a, &h, &p).await?;
    check(&a, &p, &id, port).await?;
    if crate::channels::origin()?.is_some() {
        let sid = h
            .get("x-asb-session-id")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        let mut v = json!({"port":port});
        if !sid.is_empty() {
            v["session_id"] = json!(sid);
        }
        return Ok(data(crate::channels::ticket(&a, &p, &id, &h, &v).await?));
    }
    Ok(data(
        json!({"sandbox_id":id,"port":port,"path":format!("/api/v1/projects/{p}/environments/{id}/services/{port}"),"protocol":"http","transport":"audited_request","websocket":false,"limits":{"request_bytes":4194304,"response_bytes":8388608,"request_timeout_ms":30000},"browser_content_policy":"sandboxed_no_scripts"}),
    ))
}
fn hop(name: &str) -> bool {
    matches!(
        name,
        "connection"
            | "upgrade"
            | "transfer-encoding"
            | "content-length"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "proxy-connection"
            | "keep-alive"
            | "te"
            | "trailer"
    )
}
pub async fn proxy(
    State(a): State<App>,
    Path(params): Path<BTreeMap<String, String>>,
    request: Request,
) -> Api<Response> {
    let p = params.get("p").ok_or_else(Problem::bad)?.clone();
    let id = params.get("id").ok_or_else(Problem::bad)?.clone();
    let port: u16 = params
        .get("port")
        .ok_or_else(Problem::bad)?
        .parse()
        .map_err(|_| Problem::bad())?;
    let mut h = request.headers().clone();
    scope(&a, &h, &p).await?;
    check(&a, &p, &id, port).await?;
    if h.get("upgrade").is_some() {
        return Err(Problem::unsupported());
    }
    let suffix = request
        .uri()
        .path()
        .split_once(&format!("/services/{port}"))
        .map(|(_, p)| p)
        .unwrap_or("");
    let mut path = if suffix.is_empty() {
        "/".into()
    } else {
        suffix.to_string()
    };
    if let Some(q) = request.uri().query() {
        path.push('?');
        path.push_str(q);
    }
    let session = h
        .get("x-asb-session-id")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned)
        .unwrap_or_else(|| format!("service-{id}"));
    ident(&session)?;
    let headers: BTreeMap<String, String> = h
        .iter()
        .filter(|(k, _)| {
            !hop(k.as_str())
                && !matches!(
                    k.as_str(),
                    "authorization" | "cookie" | "host" | "origin" | "referer"
                )
                && !k.as_str().starts_with("x-asb-")
                && !k.as_str().starts_with("x-agentsandbox-")
        })
        .filter_map(|(k, v)| v.to_str().ok().map(|v| (k.to_string(), v.to_owned())))
        .collect();
    let method = request.method().to_string();
    let body = to_bytes(request.into_body(), 4 * 1024 * 1024)
        .await
        .map_err(|_| Problem::bad())?;
    use base64::Engine;
    let req:asb_protocol::Submit=serde_json::from_value(json!({"session_id":session,"environment":{"mode":"connect","sandbox_id":id},"call":{"type":"http.request","http":{"port":port,"method":method,"path":path,"headers":headers,"body_base64":base64::engine::general_purpose::STANDARD.encode(body),"timeout_ms":30000}},"wait_timeout_ms":30000,"run_timeout_ms":30000})).map_err(|_|Problem::bad())?;
    if !h.contains_key("idempotency-key") {
        h.insert(
            "idempotency-key",
            HeaderValue::from_str(&asb_protocol::new_id()).unwrap(),
        );
    }
    let (_, Json(accepted)) =
        operations::submit(State(a.clone()), Path(p.clone()), h.clone(), Json(req)).await?;
    let op = accepted["operation_id"]
        .as_str()
        .ok_or_else(Problem::bad)?
        .to_owned();
    let until = Instant::now() + Duration::from_secs(65);
    loop {
        let (status, Json(result)) =
            operations::result(State(a.clone()), Path((p.clone(), op.clone())), h.clone()).await?;
        if status != StatusCode::ACCEPTED {
            let http = &result["http"];
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(http["body_base64"].as_str().ok_or_else(Problem::bad)?)
                .map_err(|_| Problem::bad())?;
            let mut response = Response::new(Body::from(bytes));
            *response.status_mut() =
                StatusCode::from_u16(http["status"].as_u64().ok_or_else(Problem::bad)? as u16)
                    .map_err(|_| Problem::bad())?;
            for (k, v) in http["headers"].as_object().into_iter().flatten() {
                if !hop(k)
                    && !matches!(
                        k.as_str(),
                        "set-cookie"
                            | "content-security-policy"
                            | "access-control-allow-origin"
                            | "access-control-allow-credentials"
                    )
                {
                    if let (Ok(k), Some(v)) = (HeaderName::from_bytes(k.as_bytes()), v.as_str()) {
                        if let Ok(v) = HeaderValue::from_str(v) {
                            response.headers_mut().insert(k, v);
                        }
                    }
                }
            }
            response
                .headers_mut()
                .insert("x-asb-operation-id", HeaderValue::from_str(&op).unwrap());
            response.headers_mut().insert(
                "content-security-policy",
                HeaderValue::from_static("sandbox; default-src 'none'; frame-ancestors 'none'"),
            );
            response.headers_mut().insert(
                "x-content-type-options",
                HeaderValue::from_static("nosniff"),
            );
            response
                .headers_mut()
                .insert("cache-control", HeaderValue::from_static("no-store"));
            return Ok(response);
        }
        if Instant::now() >= until {
            let mut response=(StatusCode::GATEWAY_TIMEOUT,Json(json!({"code":"ServiceOutcomePending","operation_id":op,"message":{"en":"Service request remains observable by operation ID","zh":"服务请求尚未确认，可按操作 ID 查回"}}))).into_response();
            response
                .headers_mut()
                .insert("x-asb-operation-id", HeaderValue::from_str(&op).unwrap());
            return Ok(response);
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
}
