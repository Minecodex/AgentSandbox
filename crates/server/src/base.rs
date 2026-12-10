use asb_protocol::digest;
use axum::{
    Json,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use sqlx::{PgPool, Postgres, Transaction};
use std::{env, fs, sync::Arc};
#[derive(Clone)]
pub struct App {
    pub channels: Arc<crate::channel_hub::Hub>,
    pub db: PgPool,
    pub objects: Arc<crate::s3::Objects>,
    pub admin_hash: String,
    pub console: Option<Arc<crate::console_auth::ConsoleAuth>>,
}
pub type Tx<'a> = Transaction<'a, Postgres>;
pub type Api<T> = Result<T, Problem>;
pub struct Problem {
    pub status: StatusCode,
    pub code: &'static str,
    pub en: String,
    pub zh: String,
    pub request_id: Option<String>,
}
impl Problem {
    pub fn new(s: u16, code: &'static str, en: impl Into<String>, zh: impl Into<String>) -> Self {
        Self {
            status: StatusCode::from_u16(s).unwrap(),
            code,
            en: en.into(),
            zh: zh.into(),
            request_id: None,
        }
    }
    pub fn bad() -> Self {
        Self::new(
            422,
            "InvalidArgument",
            "Invalid request parameters",
            "请求参数无效",
        )
    }
    pub fn missing() -> Self {
        Self::new(
            404,
            "NotFound",
            "Not found or retention expired",
            "记录不存在或留存已到期",
        )
    }
    pub fn conflict() -> Self {
        Self::new(
            409,
            "Conflict",
            "State or idempotency conflict",
            "状态或幂等键冲突",
        )
    }
    pub fn unsupported() -> Self {
        Self::new(
            422,
            "UnsupportedCapability",
            "Required capability is unavailable",
            "所需能力不可用",
        )
    }
    pub fn forbidden() -> Self {
        Self::new(
            403,
            "Forbidden",
            "Project or manager access denied",
            "项目或管理器未授权",
        )
    }
}
impl IntoResponse for Problem {
    fn into_response(self) -> Response {
        let mut body = json!({"code":self.code,"message":{"en":self.en,"zh":self.zh}});
        if let Some(id) = self.request_id {
            body["request_id"] = json!(id);
        }
        (self.status, Json(body)).into_response()
    }
}
impl From<sqlx::Error> for Problem {
    fn from(e: sqlx::Error) -> Self {
        match &e {
            sqlx::Error::RowNotFound => Self::missing(),
            sqlx::Error::Database(d) if d.is_unique_violation() => Self::conflict(),
            _ => {
                eprintln!("database operation failed: {e}");
                Self::new(
                    503,
                    "StoreUnavailable",
                    "Database is unavailable",
                    "数据库暂不可用",
                )
            }
        }
    }
}
pub fn setting(name: &str) -> anyhow::Result<String> {
    if let Ok(file) = env::var(format!("{name}_FILE")) {
        return Ok(fs::read_to_string(file)?.trim_end().into());
    }
    Ok(env::var(name)?)
}
pub fn token(h: &HeaderMap) -> Api<&str> {
    h.get("authorization")
        .and_then(|s| s.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .filter(|s| s.len() >= 24)
        .ok_or_else(|| {
            Problem::new(
                401,
                "Unauthorized",
                "A valid credential is required",
                "需要有效凭据",
            )
        })
}
fn equals(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |n, (x, y)| n | (x ^ y)) == 0
}
pub fn admin(app: &App, h: &HeaderMap) -> Api<()> {
    if equals(&digest(token(h)?), &app.admin_hash) {
        Ok(())
    } else {
        Err(Problem::forbidden())
    }
}
pub async fn scope(app: &App, h: &HeaderMap, p: &str) -> Api<()> {
    let hash = digest(token(h)?);
    if equals(&hash, &app.admin_hash) {
        return Ok(());
    }
    let valid:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM asb_tokens t JOIN asb_projects p ON p.id=t.project WHERE t.digest=$1 AND t.project=$2 AND t.enabled AND p.enabled)")
        .bind(hash).bind(p).fetch_one(&app.db).await?;
    if valid {
        Ok(())
    } else {
        Err(Problem::forbidden())
    }
}
pub fn str_at<'a>(v: &'a Value, k: &str) -> Api<&'a str> {
    v[k].as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(Problem::bad)
}
pub fn ident(v: &str) -> Api<&str> {
    if asb_protocol::safe_id(v) {
        Ok(v)
    } else {
        Err(Problem::bad())
    }
}
pub fn key(h: &HeaderMap) -> Api<String> {
    let s = h
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .filter(|v| !v.is_empty() && v.len() <= 128 && v.bytes().all(|b| matches!(b, 33..=126)))
        .ok_or_else(Problem::bad)?;
    Ok(s.into())
}
pub async fn transaction(app: &App) -> Api<Tx<'_>> {
    let mut tx = app.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(715335902)")
        .execute(&mut *tx)
        .await?;
    Ok(tx)
}
pub async fn task(
    tx: &mut Tx<'_>,
    id: &str,
    env: &str,
    op: Option<&str>,
    manager: &str,
    kind: &str,
    payload: Value,
) -> Api<()> {
    sqlx::query("INSERT INTO asb_tasks(id,env,op,manager,kind,payload) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING")
        .bind(id).bind(env).bind(op).bind(manager).bind(kind).bind(payload).execute(&mut **tx).await?;
    Ok(())
}
pub async fn touch(
    tx: &mut Tx<'_>,
    project: &str,
    session: &str,
    labels: Option<Value>,
) -> Api<()> {
    sqlx::query("INSERT INTO asb_sessions(project,id,labels) VALUES ($1,$2,coalesce($3,'[]'::jsonb)) ON CONFLICT(project,id) DO UPDATE SET touched=now(),labels=coalesce($3,asb_sessions.labels) WHERE asb_sessions.touched+interval '7 days'>now() OR asb_session_active(asb_sessions.project,asb_sessions.id)")
        .bind(project).bind(session).bind(labels).execute(&mut **tx).await?;
    Ok(())
}
pub async fn event(tx: &mut Tx<'_>, op: &str, source: &str, seq: i64, body: Value) -> Api<()> {
    if let Some(id) = body["event_id"].as_str() {
        let moved=sqlx::query("UPDATE asb_outbox SET conflict=true WHERE op=$1 AND body->>'event_id'=$2 AND (source<>$3 OR seq<>$4)").bind(op).bind(id).bind(source).bind(seq).execute(&mut **tx).await?.rows_affected();
        if moved > 0 {
            sqlx::query("INSERT INTO asb_observation_projection(op,delivery_state) VALUES($1,'conflict') ON CONFLICT(op) DO UPDATE SET delivery_state='conflict',checked_at=now()").bind(op).execute(&mut **tx).await?;
            return Ok(());
        }
    }
    sqlx::query("INSERT INTO asb_outbox(op,source,seq,body) VALUES($1,$2,$3,$4) ON CONFLICT(op,source,seq) DO UPDATE SET conflict=asb_outbox.conflict OR asb_outbox.body<>excluded.body")
        .bind(op).bind(source).bind(seq).bind(body).execute(&mut **tx).await?;
    sqlx::query("INSERT INTO asb_observation_projection(op,delivery_state) SELECT $1,CASE WHEN conflict THEN 'conflict' ELSE 'pending' END FROM asb_outbox WHERE op=$1 AND source=$2 AND seq=$3 AND(NOT indexed OR conflict) ON CONFLICT(op) DO UPDATE SET delivery_state=excluded.delivery_state,checked_at=now()")
    .bind(op).bind(source).bind(seq).execute(&mut **tx).await?;
    Ok(())
}
pub fn allowed(config: &Value, manager: &str) -> bool {
    config["manager_ids"]
        .as_array()
        .is_some_and(|a| a.iter().any(|v| v == manager))
}
pub fn has(report: &Value, key: &str) -> bool {
    report["capabilities"].get(key).and_then(Value::as_bool) == Some(true)
}
pub fn data(v: Value) -> Json<Value> {
    Json(v)
}
pub fn text_secret() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}
