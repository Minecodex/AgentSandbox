use crate::base::*;
use anyhow::{Context, ensure};
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use axum::{
    Extension, Json,
    extract::{ConnectInfo, Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Utc};
use hmac::{Hmac, Mac};
use serde::Deserialize;
use serde_json::json;
use sha2::Sha256;
use sqlx::Row;
use std::{
    collections::HashMap,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::Semaphore;

const COOKIE: &str = "asb_console";
const HOURS: i64 = 12;

pub struct ConsoleAuth {
    username: String,
    password_hash: String,
    credential_id: String,
    bearer: HeaderValue,
    secure: bool,
    origin: Option<String>,
    attempts: Mutex<HashMap<IpAddr, (Instant, u32)>>,
    permits: Arc<Semaphore>,
}

fn optional(name: &str, default: &str) -> anyhow::Result<String> {
    if let Some(path) = std::env::var_os(format!("{name}_FILE")) {
        let text = std::fs::read_to_string(path)?;
        Ok(text
            .strip_suffix("\r\n")
            .or_else(|| text.strip_suffix('\n'))
            .unwrap_or(&text)
            .into())
    } else if std::env::var_os(name).is_some() {
        Ok(std::env::var(name)?)
    } else {
        Ok(default.into())
    }
}

impl ConsoleAuth {
    pub fn from_env(machine: &str) -> anyhow::Result<Self> {
        Self::new(
            &optional("ASB_ADMIN_USERNAME", "admin")?,
            &optional("ASB_ADMIN_PASSWORD", "admin123")?,
            machine,
            optional("ASB_COOKIE_SECURE", "false")?
                .parse()
                .context("ASB_COOKIE_SECURE must be true or false / Cookie 配置无效")?,
            optional("ASB_PUBLIC_ORIGIN", "")?,
        )
    }

    fn new(
        username: &str,
        password: &str,
        machine: &str,
        secure: bool,
        origin: String,
    ) -> anyhow::Result<Self> {
        ensure!(
            !username.is_empty()
                && username.trim() == username
                && username.len() <= 128
                && !username.chars().any(char::is_control),
            "Administrator username is invalid / 管理员用户名无效"
        );
        ensure!(
            password.chars().count() >= 8
                && password.len() <= 1024
                && !password.trim().is_empty()
                && !password.contains(['\r', '\n', '\0']),
            "Administrator password requires 8 characters / 管理员密码至少需要 8 个字符"
        );
        let salt = SaltString::encode_b64(uuid::Uuid::new_v4().as_bytes())?;
        let password_hash = Argon2::default()
            .hash_password(password.as_bytes(), &salt)?
            .to_string();
        let mut mac = Hmac::<Sha256>::new_from_slice(machine.as_bytes())?;
        mac.update(username.as_bytes());
        mac.update(&[0]);
        mac.update(password.as_bytes());
        let origin = if origin.is_empty() {
            None
        } else {
            let url = url::Url::parse(&origin)?;
            ensure!(
                matches!(url.scheme(), "http" | "https")
                    && url.host_str().is_some()
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.path() == "/"
                    && url.query().is_none()
                    && url.fragment().is_none(),
                "Invalid public origin / 控制台来源地址无效"
            );
            Some(url.origin().ascii_serialization())
        };
        let mut bearer = HeaderValue::from_str(&format!("Bearer {machine}"))?;
        bearer.set_sensitive(true);
        Ok(Self {
            username: username.into(),
            password_hash,
            credential_id: hex::encode(mac.finalize().into_bytes()),
            bearer,
            secure,
            origin,
            attempts: Mutex::new(HashMap::new()),
            permits: Arc::new(Semaphore::new(2)),
        })
    }

    fn correct(&self, username: &str, password: &str) -> bool {
        let password_ok = PasswordHash::new(&self.password_hash)
            .ok()
            .is_some_and(|hash| {
                Argon2::default()
                    .verify_password(password.as_bytes(), &hash)
                    .is_ok()
            });
        password_ok && username == self.username
    }

    fn attempt(&self, ip: IpAddr) -> Api<()> {
        let mut entries = self.attempts.lock().unwrap();
        entries.retain(|_, (at, _)| at.elapsed() < Duration::from_secs(60));
        if entries.len() >= 1024 && !entries.contains_key(&ip) {
            return Err(limited());
        }
        let (_, count) = entries.entry(ip).or_insert((Instant::now(), 0));
        if *count >= 10 {
            return Err(limited());
        }
        *count += 1;
        Ok(())
    }

    fn browser_request(&self, h: &HeaderMap) -> Api<()> {
        if h.get("x-asb-console").and_then(|v| v.to_str().ok()) != Some("1") {
            return Err(Problem::forbidden());
        }
        if let Some(origin) = h.get(header::ORIGIN) {
            let origin = origin.to_str().map_err(|_| Problem::forbidden())?;
            let expected = match &self.origin {
                Some(origin) => origin.clone(),
                None => format!(
                    "{}://{}",
                    if self.secure { "https" } else { "http" },
                    h.get(header::HOST)
                        .and_then(|v| v.to_str().ok())
                        .ok_or_else(Problem::forbidden)?
                ),
            };
            if origin != expected {
                return Err(Problem::forbidden());
            }
        }
        Ok(())
    }

    fn cookie(&self, value: &str, clear: bool) -> String {
        format!(
            "{COOKIE}={value}; Path=/api/v1; HttpOnly; SameSite=Strict; Max-Age={}{}",
            if clear { 0 } else { HOURS * 3600 },
            if self.secure { "; Secure" } else { "" }
        )
    }
}

fn limited() -> Problem {
    Problem::new(
        429,
        "LoginRateLimited",
        "Too many sign-in attempts; try again in a minute",
        "登录尝试过多，请一分钟后重试",
    )
}
fn unavailable() -> Problem {
    Problem::new(
        503,
        "LoginUnavailable",
        "Sign in is temporarily unavailable",
        "登录暂不可用",
    )
}
fn unauthorized() -> Problem {
    Problem::new(401, "SessionExpired", "Please sign in again", "请重新登录")
}
fn cookie_token(h: &HeaderMap) -> Option<&str> {
    h.get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|v| v.trim().split_once('='))
        .find_map(|(name, value)| {
            (name == COOKIE && value.len() == 64 && value.bytes().all(|c| c.is_ascii_hexdigit()))
                .then_some(value)
        })
}

#[derive(Clone)]
pub struct Session {
    username: String,
    expires: DateTime<Utc>,
}
impl Session {
    fn value(&self) -> serde_json::Value {
        json!({"username":self.username,"expires_at":self.expires})
    }
}

pub async fn authenticate(State(a): State<App>, mut req: Request, next: Next) -> Response {
    // An explicit project/CLI bearer always determines identity, even in a signed-in browser.
    if !req.headers().contains_key(header::AUTHORIZATION) {
        if let (Some(auth), Some(token)) = (&a.console, cookie_token(req.headers())) {
            let row = sqlx::query("SELECT username,expires FROM asb_console_sessions WHERE id_hash=$1 AND credential_id=$2 AND username=$3 AND expires>now()")
                .bind(asb_protocol::digest(token)).bind(&auth.credential_id).bind(&auth.username).fetch_optional(&a.db).await;
            match row {
                Err(e) => return Problem::from(e).into_response(),
                Ok(Some(row)) => {
                    if !matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS) {
                        if let Err(e) = auth.browser_request(req.headers()) {
                            return e.into_response();
                        }
                    }
                    let session = Session {
                        username: row.get("username"),
                        expires: row.get("expires"),
                    };
                    // Translate verified cookie identity only inside the server. No machine credential reaches the browser.
                    req.headers_mut()
                        .insert(header::AUTHORIZATION, auth.bearer.clone());
                    req.extensions_mut().insert(session);
                }
                Ok(None) => {
                    if req.uri().path() != "/auth/session"
                        && !req.uri().path().ends_with("/auth/session")
                    {
                        return unauthorized().into_response();
                    }
                }
            }
        }
    }
    next.run(req).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Credentials {
    username: String,
    password: String,
}

pub async fn login(
    State(a): State<App>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    h: HeaderMap,
    payload: Result<Json<Credentials>, axum::extract::rejection::JsonRejection>,
) -> Api<Response> {
    let Json(c) = payload.map_err(|e| {
        Problem::new(
            e.status().as_u16(),
            "InvalidLoginRequest",
            "Invalid sign-in request",
            "登录请求无效",
        )
    })?;
    let auth = a.console.as_ref().ok_or_else(unavailable)?.clone();
    auth.browser_request(&h)?;
    if c.username.len() > 128 || c.password.len() > 1024 {
        return Err(Problem::bad());
    }
    let ip = peer
        .map(|p| p.0.0.ip())
        .unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST));
    auth.attempt(ip)?;
    let permit = auth
        .permits
        .clone()
        .try_acquire_owned()
        .map_err(|_| limited())?;
    let check = auth.clone();
    let valid = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        check.correct(&c.username, &c.password)
    })
    .await
    .map_err(|_| unavailable())?;
    if !valid {
        return Err(Problem::new(
            401,
            "InvalidCredentials",
            "Incorrect username or password",
            "用户名或密码错误",
        ));
    }
    auth.attempts.lock().unwrap().remove(&ip);
    let token = text_secret();
    let expires = Utc::now() + chrono::Duration::hours(HOURS);
    let mut tx = a.db.begin().await?;
    sqlx::query("DELETE FROM asb_console_sessions WHERE expires<=now()")
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO asb_console_sessions(id_hash,username,credential_id,expires) VALUES($1,$2,$3,$4)")
        .bind(asb_protocol::digest(&token)).bind(&auth.username).bind(&auth.credential_id).bind(expires).execute(&mut *tx).await?;
    tx.commit().await?;
    let session = Session {
        username: auth.username.clone(),
        expires,
    };
    Ok((
        StatusCode::OK,
        [
            (header::SET_COOKIE, auth.cookie(&token, false)),
            (header::CACHE_CONTROL, "no-store".into()),
        ],
        Json(session.value()),
    )
        .into_response())
}

pub async fn current(session: Option<Extension<Session>>) -> Api<Response> {
    let session = session.ok_or_else(unauthorized)?.0;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(session.value())).into_response())
}

pub async fn logout(State(a): State<App>, h: HeaderMap) -> Api<Response> {
    let auth = a.console.as_ref().ok_or_else(unavailable)?;
    auth.browser_request(&h)?;
    if let Some(token) = cookie_token(&h) {
        sqlx::query("DELETE FROM asb_console_sessions WHERE id_hash=$1")
            .bind(asb_protocol::digest(token))
            .execute(&a.db)
            .await?;
    }
    Ok((
        StatusCode::NO_CONTENT,
        [
            (header::SET_COOKIE, auth.cookie("", true)),
            (header::CACHE_CONTROL, "no-store".into()),
        ],
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn auth() -> ConsoleAuth {
        ConsoleAuth::new(
            "admin",
            "admin123",
            "a sufficiently long private machine credential",
            false,
            "".into(),
        )
        .unwrap()
    }
    #[test]
    fn password_hash_and_cookie_are_server_side() {
        let a = auth();
        let b = auth();
        assert!(a.correct("admin", "admin123"));
        assert!(!a.correct("other", "admin123"));
        assert!(!a.correct("admin", "bad"));
        assert_ne!(a.password_hash, b.password_hash);
        assert_eq!(a.credential_id, b.credential_id);
        let changed = ConsoleAuth::new(
            "admin",
            "different-password",
            "a sufficiently long private machine credential",
            true,
            "".into(),
        )
        .unwrap();
        assert_ne!(a.credential_id, changed.credential_id);
        assert!(
            a.cookie("opaque", false)
                .contains("HttpOnly; SameSite=Strict")
        );
        assert!(changed.cookie("opaque", false).ends_with("; Secure"));
        assert!(a.cookie("", true).contains("Max-Age=0"));
    }
    #[test]
    fn csrf_and_attempts_are_bounded() {
        let a = auth();
        let mut h = HeaderMap::new();
        assert!(a.browser_request(&h).is_err());
        h.insert("x-asb-console", HeaderValue::from_static("1"));
        h.insert(header::HOST, HeaderValue::from_static("localhost:18085"));
        h.insert(
            header::ORIGIN,
            HeaderValue::from_static("http://localhost:18085"),
        );
        assert!(a.browser_request(&h).is_ok());
        h.insert(
            header::ORIGIN,
            HeaderValue::from_static("https://foreign.example"),
        );
        assert!(a.browser_request(&h).is_err());
        let ip = IpAddr::V4(Ipv4Addr::LOCALHOST);
        for _ in 0..10 {
            assert!(a.attempt(ip).is_ok());
        }
        assert!(a.attempt(ip).is_err());
        assert!(a.attempt(IpAddr::V4(Ipv4Addr::new(127, 0, 0, 2))).is_ok());
    }
}
