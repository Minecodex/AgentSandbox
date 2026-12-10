use crate::base::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::Value;
use sqlx::Row;
pub async fn append(tx: &mut Tx<'_>, op: &str, r: &Value) -> Api<()> {
    let Some(data) = r["log_chunk"].as_str() else {
        return Ok(());
    };
    let bytes = STANDARD.decode(data).map_err(|_| Problem::bad())?;
    let offset = r["log_offset"]
        .as_i64()
        .filter(|n| *n >= 0)
        .ok_or_else(Problem::bad)?;
    if bytes.is_empty() {
        return Ok(());
    }
    if offset + bytes.len() as i64 > 4 << 20 {
        return Err(Problem::bad());
    }
    let end: i64 = sqlx::query_scalar(
        "SELECT coalesce(max(offset_bytes+length(data)),0)::bigint FROM asb_log_chunks WHERE op=$1",
    )
    .bind(op)
    .fetch_one(&mut **tx)
    .await?;
    if end == offset {
        sqlx::query("INSERT INTO asb_log_chunks VALUES($1,$2,$3)")
            .bind(op)
            .bind(offset)
            .bind(bytes)
            .execute(&mut **tx)
            .await?;
        return Ok(());
    }
    let old: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT data FROM asb_log_chunks WHERE op=$1 AND offset_bytes=$2")
            .bind(op)
            .bind(offset)
            .fetch_optional(&mut **tx)
            .await?;
    if old.as_deref() != Some(bytes.as_slice()) {
        return Err(Problem::conflict());
    }
    Ok(())
}
pub async fn text(a: &App, op: &str, running: bool) -> Api<String> {
    let chunks = sqlx::query("SELECT data FROM asb_log_chunks WHERE op=$1 ORDER BY offset_bytes")
        .bind(op)
        .fetch_all(&a.db)
        .await?;
    let mut bytes = Vec::new();
    for r in chunks {
        bytes.extend(r.get::<Vec<u8>, _>("data"));
    }
    if running {
        if let Err(e) = std::str::from_utf8(&bytes) {
            if e.error_len().is_none() {
                bytes.truncate(e.valid_up_to());
            }
        }
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}
