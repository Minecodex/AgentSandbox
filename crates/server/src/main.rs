mod base;
mod channel_hub;
mod channels;
mod console;
mod console_auth;
mod console_query;
mod data_access;
mod data_gateway;
mod dispatch;
mod dispatch_guard;
mod environments;
mod evidence;
mod extra;
mod features;
mod history;
mod initialization;
mod lifecycle;
mod logs;
mod management;
mod metrics;
mod migrations;
mod operations;
mod output_stream;
mod pages;
mod queue;
mod receipts;
mod retention;
mod s3;
mod services;
mod snapshots;
mod source;
mod timeline;
mod timings;
mod validation;
mod volumes;
mod warm;
use anyhow::{Context, Result};
use axum::{
    Extension, Router,
    extract::DefaultBodyLimit,
    routing::{delete, get, patch, post},
};
use base::{App, setting};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, pem::PemObject};
use sqlx::postgres::PgPoolOptions;
use std::{net::SocketAddr, sync::Arc, time::Duration};
use tower_http::services::ServeDir;
fn public() -> Router<App> {
    Router::new()
        .route(
            "/projects/{p}/sessions/{id}/initializations",
            get(initialization::list),
        )
        .route("/admin/data-access", get(data_access::admin_list))
        .route("/projects/{p}/prewarm", get(warm::list).post(warm::save))
        .route(
            "/projects/{p}/prewarm/{id}",
            axum::routing::delete(warm::delete),
        )
        .route("/projects/{p}/prewarm/{id}/acquire", post(warm::acquire))
        .route(
            "/projects/{p}/volumes",
            get(volumes::list).post(volumes::create),
        )
        .route(
            "/projects/{p}/volumes/{id}",
            get(volumes::get).delete(volumes::delete),
        )
        .route(
            "/projects/{p}/environments/{id}/channels",
            post(channels::issue),
        )
        .route("/projects/{p}/sessions/{id}/access", get(data_access::list))
        .route(
            "/projects/{p}/environments/{id}/metrics",
            get(metrics::workload),
        )
        .route(
            "/admin/projects",
            get(management::projects).post(management::save_project),
        )
        .route(
            "/admin/manager-groups",
            get(management::groups).post(management::new_group),
        )
        .route(
            "/admin/managers",
            get(management::managers).post(management::save_manager),
        )
        .route(
            "/admin/managers/{m}/nodes/{n}/metrics",
            get(metrics::history),
        )
        .route(
            "/admin/projects/{p}/keys",
            get(management::keys).post(management::new_key),
        )
        .route("/admin/projects/{p}/keys/{id}", delete(management::revoke))
        .route(
            "/projects/{p}/managers/{m}/capabilities",
            get(management::capabilities),
        )
        .route(
            "/projects/{p}/templates",
            get(management::templates).post(management::new_template),
        )
        .route(
            "/projects/{p}/templates/{id}",
            get(management::template).delete(management::delete_template),
        )
        .route(
            "/projects/{p}/environments",
            get(environments::list).post(environments::create),
        )
        .route(
            "/projects/{p}/environments/{id}",
            get(environments::get).delete(environments::release),
        )
        .route(
            "/projects/{p}/environments/{id}/metadata",
            patch(environments::metadata),
        )
        .route(
            "/projects/{p}/environments/{id}/renew",
            post(features::renew),
        )
        .route(
            "/projects/{p}/lifecycle-tasks/{id}",
            get(extra::lifecycle_task),
        )
        .route("/admin/console-data", get(console::load))
        .route(
            "/projects/{p}/environments/{id}/lifecycle-tasks",
            get(extra::lifecycle_tasks),
        )
        .route(
            "/projects/{p}/environments/{id}/endpoints/{port}",
            get(services::endpoint),
        )
        .route(
            "/projects/{p}/environments/{id}/services/{port}",
            axum::routing::any(services::proxy),
        )
        .route(
            "/projects/{p}/environments/{id}/services/{port}/{*path}",
            axum::routing::any(services::proxy),
        )
        .route(
            "/projects/{p}/environments/{id}/lifecycle/{action}",
            post(extra::lifecycle),
        )
        .route(
            "/projects/{p}/environments/{id}/shell-sessions",
            get(features::shells).post(features::shell_create),
        )
        .route(
            "/projects/{p}/environments/{id}/shell-sessions/{s}",
            get(features::shell_get).delete(features::shell_close),
        )
        .route(
            "/projects/{p}/environments/{id}/commands/{c}/status",
            get(features::status),
        )
        .route(
            "/projects/{p}/environments/{id}/commands/{c}/logs",
            get(features::logs),
        )
        .route(
            "/projects/{p}/environments/{id}/commands/{c}/interrupt",
            post(features::interrupt),
        )
        .route(
            "/projects/{p}/operations",
            get(operations::list).post(operations::submit),
        )
        .route("/projects/{p}/operations/{id}", get(operations::get))
        .route(
            "/projects/{p}/operations/{id}/result",
            get(operations::result),
        )
        .route(
            "/projects/{p}/operations/{id}/cancel",
            post(operations::cancel),
        )
        .route(
            "/projects/{p}/operations/{id}/outputs",
            get(operations::outputs),
        )
        .route(
            "/projects/{p}/operations/{id}/outputs/{f}/content",
            get(operations::download),
        )
        .route(
            "/projects/{p}/operations/{id}/evidence",
            get(history::evidence),
        )
        .route(
            "/projects/{p}/operations/{id}/evidence/replay",
            post(history::replay),
        )
        .route(
            "/projects/{p}/operations/{id}/output",
            get(output_stream::stream),
        )
        .route(
            "/projects/{p}/operations/{id}/reconcile",
            post(extra::reconcile),
        )
        .route(
            "/projects/{p}/operation-receipts/by-key",
            get(history::by_key),
        )
        .route("/projects/{p}/requests", get(history::rejections))
        .route("/projects/{p}/requests/{id}", get(history::rejected))
        .route("/projects/{p}/admission-checks", post(operations::check))
        .route("/projects/{p}/workspace-sources", post(source::upload))
        .route("/projects/{p}/sessions", get(history::sessions))
        .route(
            "/projects/{p}/sessions/{id}/timeline",
            get(history::timeline),
        )
        .route(
            "/projects/{p}/evidence-policy",
            get(extra::evidence_policy).put(extra::set_evidence),
        )
        .route(
            "/projects/{p}/storage-policy",
            get(extra::storage_policy).put(extra::set_storage),
        )
        .layer(DefaultBodyLimit::max(24 << 20))
        .layer(axum::middleware::map_response(bidi))
}
async fn bidi(response: axum::response::Response) -> axum::response::Response {
    use axum::response::IntoResponse;
    let status = response.status();
    if (status.is_client_error() || status.is_server_error())
        && !response
            .headers()
            .get("content-type")
            .and_then(|h| h.to_str().ok())
            .is_some_and(|v| v.starts_with("application/json"))
    {
        return base::Problem::new(
            status.as_u16(),
            "InvalidRequest",
            "Request could not be processed",
            "无法处理此请求",
        )
        .into_response();
    }
    response
}
async fn dependencies(
    axum::extract::State(app): axum::extract::State<App>,
) -> (axum::http::StatusCode, axum::Json<serde_json::Value>) {
    let pg = sqlx::query("SELECT 1").execute(&app.db).await.is_ok();
    let objects = matches!(
        tokio::time::timeout(Duration::from_secs(3), app.objects.ready()).await,
        Ok(Ok(()))
    );
    (
        if pg && objects {
            axum::http::StatusCode::OK
        } else {
            axum::http::StatusCode::SERVICE_UNAVAILABLE
        },
        axum::Json(serde_json::json!({"ready":pg&&objects,"postgres":pg,"s3":objects})),
    )
}
async fn ready(
    axum::extract::State(app): axum::extract::State<App>,
) -> (axum::http::StatusCode, axum::Json<serde_json::Value>) {
    let pg = sqlx::query("SELECT 1").execute(&app.db).await.is_ok();
    (
        if pg {
            axum::http::StatusCode::OK
        } else {
            axum::http::StatusCode::SERVICE_UNAVAILABLE
        },
        axum::Json(serde_json::json!({"ready":pg,"postgres":pg})),
    )
}
async fn internal(app: App) -> Result<()> {
    let certs = CertificateDer::pem_file_iter(std::env::var("ASB_TLS_CERT")?)?
        .collect::<Result<Vec<_>, _>>()?;
    let key = PrivateKeyDer::from_pem_file(std::env::var("ASB_TLS_KEY")?)?;
    let mut roots = rustls::RootCertStore::empty();
    for c in CertificateDer::pem_file_iter(std::env::var("ASB_RUNNER_CA")?)? {
        roots.add(c?)?;
    }
    let verifier = rustls::server::WebPkiClientVerifier::builder(Arc::new(roots)).build()?;
    let tls = rustls::ServerConfig::builder()
        .with_client_cert_verifier(verifier)
        .with_single_cert(certs, key)?;
    let accept = tokio_rustls::TlsAcceptor::from(Arc::new(tls));
    let listener = tokio::net::TcpListener::bind(
        std::env::var("ASB_INTERNAL_BIND").unwrap_or("0.0.0.0:8443".into()),
    )
    .await?;
    let router = Router::new()
        .route("/internal/managers/{m}/poll", post(dispatch::poll))
        .route("/internal/managers/{m}/volumes", post(volumes::poll))
        .route("/internal/managers/{m}/volumes/{id}", post(volumes::ack))
        .route("/internal/managers/{m}/channels", post(channels::poll))
        .route(
            "/internal/managers/{m}/channels/{id}",
            get(channels::attach).delete(channels::reject),
        )
        .route("/internal/managers/{m}/tasks/{id}", post(dispatch::ack))
        .route(
            "/internal/managers/{m}/outputs/{op}/{file}",
            axum::routing::put(dispatch::upload),
        )
        .route(
            "/internal/managers/{m}/sources/{p}/{id}",
            get(extra::source_content),
        )
        .route(
            "/internal/managers/{m}/snapshots/{task}",
            post(snapshots::store),
        )
        .route(
            "/internal/attempts/{attempt}/sources/{source}/events",
            post(extra::events),
        )
        .route(
            "/internal/attempts/{attempt}/receipts/{receipt}",
            axum::routing::put(receipts::put),
        )
        .layer(DefaultBodyLimit::max(256 << 20))
        .with_state(app);
    loop {
        let (sock, _) = listener.accept().await?;
        let tls = accept.clone();
        let router = router.clone();
        tokio::spawn(async move {
            let Ok(Ok(stream)) =
                tokio::time::timeout(Duration::from_secs(10), tls.accept(sock)).await
            else {
                return;
            };
            let Some(cert) = stream
                .get_ref()
                .1
                .peer_certificates()
                .and_then(|c| c.first())
            else {
                return;
            };
            let service = router.layer(Extension(dispatch::Identity(asb_protocol::digest(
                cert.as_ref(),
            ))));
            let _ =
                hyper_util::server::conn::auto::Builder::new(hyper_util::rt::TokioExecutor::new())
                    .serve_connection_with_upgrades(
                        hyper_util::rt::TokioIo::new(stream),
                        hyper_util::service::TowerToHyperService::new(service),
                    )
                    .await;
        });
    }
}
async fn coordinator(app: App) {
    let projections = app.clone();
    tokio::spawn(async move {
        loop {
            if std::env::var_os("ASB_PAUSE_INDEX").is_none() {
                let _ = evidence::refresh_projections(&projections).await;
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    });
    let indexer = app.clone();
    tokio::spawn(async move {
        loop {
            if std::env::var_os("ASB_PAUSE_INDEX").is_none() {
                let _ = evidence::index_batch(&indexer).await;
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
    });
    let exporter = app.clone();
    tokio::spawn(async move {
        loop {
            if std::env::var_os("ASB_PAUSE_INDEX").is_none() {
                let _ = evidence::export_one(&exporter).await;
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    });
    let mut i = 0u64;
    loop {
        if let Err(e) = dispatch::maintain(&app).await {
            eprintln!("coordinator: {}", e.code);
        }
        if i % 10 == 0 {
            if let Err(e) = warm::maintain(&app).await {
                eprintln!("prewarm: {}", e.code);
            }
        }
        if i % 100 == 0 {
            if let Err(e) = history::retention(&app).await {
                eprintln!("retention: {}", e.code);
            }
        }
        i = i.wrapping_add(1);
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}
#[tokio::main]
async fn main() -> Result<()> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let db = PgPoolOptions::new()
        .max_connections(12)
        .connect(&setting("ASB_DATABASE_URL")?)
        .await?;
    migrations::apply(&db).await?;
    let worker = std::env::args().nth(1).as_deref() == Some("worker");
    let (admin_hash, console) = if worker {
        (String::new(), None)
    } else {
        let token = setting("ASB_ADMIN_TOKEN")?;
        anyhow::ensure!(
            token.len() >= 32,
            "administrator credential must contain at least 32 characters"
        );
        (
            asb_protocol::digest(&token),
            Some(Arc::new(console_auth::ConsoleAuth::from_env(&token)?)),
        )
    };
    let app = App {
        channels: Arc::new(channel_hub::Hub::default()),
        db,
        objects: Arc::new(s3::Objects::from_env()?),
        admin_hash,
        console,
    };
    if worker {
        coordinator(app).await;
        return Ok(());
    }
    if std::env::var_os("ASB_EXTERNAL_WORKER").is_none() {
        tokio::spawn(coordinator(app.clone()));
    }
    if channels::origin()
        .map_err(|_| anyhow::anyhow!("invalid data origin"))?
        .is_some()
    {
        let gateway = app.clone();
        tokio::spawn(async move {
            if let Err(e) = data_gateway::serve(gateway).await {
                eprintln!("data gateway stopped: {e}");
                std::process::exit(1)
            }
        });
    }
    let bind: SocketAddr = std::env::var("ASB_BIND")
        .unwrap_or("127.0.0.1:8080".into())
        .parse()?;
    let listener = tokio::net::TcpListener::bind(bind).await?;
    let mut router = Router::new()
        .route("/healthz", get(|| async { "ok" }))
        .route("/readyz", get(ready))
        .route("/dependenciesz", get(dependencies))
        .nest(
            "/api/v1",
            public()
                .route(
                    "/auth/session",
                    get(console_auth::current)
                        .post(console_auth::login)
                        .delete(console_auth::logout)
                        .layer(DefaultBodyLimit::max(4096)),
                )
                .layer(axum::middleware::from_fn_with_state(
                    app.clone(),
                    console_auth::authenticate,
                )),
        );
    if let Ok(dir) = std::env::var("ASB_WEB_DIR") {
        router = router.fallback_service(ServeDir::new(dir).append_index_html_on_directories(true));
    }
    let web = axum::serve(
        listener,
        router
            .with_state(app.clone())
            .into_make_service_with_connect_info::<SocketAddr>(),
    )
    .into_future();
    tokio::select! {r=web=>r.context("public listener"),r=internal(app)=>r.context("mTLS runner listener")}
}
