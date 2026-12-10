use anyhow::{Result, bail};
use sqlx::PgPool;
use std::time::Duration;
const MIGRATIONS: &[(i32, &str)] = &[
    (1, include_str!("../migrations/001.sql")),
    (2, include_str!("../migrations/002.sql")),
    (3, include_str!("../migrations/003.sql")),
    (4, include_str!("../migrations/004.sql")),
    (5, include_str!("../migrations/005.sql")),
    (6, include_str!("../migrations/006.sql")),
    (7, include_str!("../migrations/007.sql")),
    (8, include_str!("../migrations/008.sql")),
    (9, include_str!("../migrations/009.sql")),
    (10, include_str!("../migrations/010.sql")),
    (11, include_str!("../migrations/011.sql")),
    (12, include_str!("../migrations/012.sql")),
];
pub async fn apply(db: &PgPool) -> Result<()> {
    for n in 0..5 {
        match apply_once(db).await {
            Ok(()) => return Ok(()),
            Err(e)
                if n < 4
                    && e.downcast_ref::<sqlx::Error>()
                        .and_then(sqlx::Error::as_database_error)
                        .and_then(|d| d.code())
                        .is_some_and(|code| matches!(code.as_ref(), "40P01" | "55P03")) =>
            {
                tokio::time::sleep(Duration::from_millis((n + 1) * 200)).await;
            }
            Err(e) => return Err(e),
        }
    }
    unreachable!()
}
async fn apply_once(db: &PgPool) -> Result<()> {
    let mut tx = db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(715335901)")
        .execute(&mut *tx)
        .await?;
    let exists: bool = sqlx::query_scalar("SELECT to_regclass('asb_schema_versions') IS NOT NULL")
        .fetch_one(&mut *tx)
        .await?;
    if !exists {
        sqlx::query("CREATE TABLE asb_schema_versions(version integer PRIMARY KEY,sha256 text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())").execute(&mut *tx).await?;
    }
    for &(version, sql) in MIGRATIONS {
        let sha = asb_protocol::digest(sql);
        let old: Option<String> =
            sqlx::query_scalar("SELECT sha256 FROM asb_schema_versions WHERE version=$1")
                .bind(version)
                .fetch_optional(&mut *tx)
                .await?;
        if let Some(prior) = old {
            if prior != sha {
                bail!(
                    "Applied migration {version} differs from this binary; append a migration instead of editing the installed version / 已应用的迁移发生变化"
                );
            }
            continue;
        }
        sqlx::query("SELECT pg_advisory_xact_lock(715335902)")
            .execute(&mut *tx)
            .await?;
        sqlx::query("SET LOCAL lock_timeout='5s'")
            .execute(&mut *tx)
            .await?;
        sqlx::raw_sql(sql).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO asb_schema_versions(version,sha256) VALUES($1,$2)")
            .bind(version)
            .bind(sha)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(())
}
