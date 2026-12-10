use crate::base::*;
use asb_protocol::{digest, new_id, relative_path};
use axum::{
    Json,
    extract::{FromRequest, Multipart, Path, Request, State},
    http::{HeaderMap, StatusCode},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{Cursor, Read};
const LIMIT: usize = 16 << 20;
fn unzip(meta: &Value, archive: &[u8]) -> Api<Vec<Value>> {
    let declared = meta["files"]
        .as_array()
        .filter(|x| x.len() <= 2048)
        .ok_or_else(Problem::bad)?;
    let mut by_name = BTreeMap::new();
    for f in declared {
        let path = str_at(f, "path")?;
        if !relative_path(path) || by_name.insert(path, f).is_some() {
            return Err(Problem::bad());
        }
    }
    let mut zip = zip::ZipArchive::new(Cursor::new(archive)).map_err(|_| Problem::bad())?;
    if zip.len() > 2048 {
        return Err(Problem::bad());
    }
    let mut total = 0usize;
    let mut files = vec![];
    for i in 0..zip.len() {
        let entry = zip.by_index(i).map_err(|_| Problem::bad())?;
        let name = entry.name().to_owned();
        if entry.is_dir() {
            continue;
        }
        let f = by_name.remove(name.as_str()).ok_or_else(Problem::bad)?;
        if entry.unix_mode().is_some_and(|m| m & 0o170000 == 0o120000)
            || entry.size() > LIMIT.saturating_sub(total) as u64
        {
            return Err(Problem::bad());
        }
        let entry_mode = entry.unix_mode().map(|n| n & 0o777);
        let mut bytes = Vec::new();
        entry
            .take((LIMIT - total + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| Problem::bad())?;
        total += bytes.len();
        if total > LIMIT
            || f["sha256"] != digest(&bytes)
            || f["size_bytes"].as_u64() != Some(bytes.len() as u64)
        {
            return Err(Problem::conflict());
        }
        let mode = asb_protocol::file_mode(f.get("mode")).map_err(|_| Problem::bad())?;
        let mode = if f.get("mode").is_some() {
            mode
        } else {
            entry_mode.unwrap_or(mode)
        };
        files.push(json!({"mode":mode,"path":name,"base64":STANDARD.encode(bytes),"sha256":f["sha256"],"tracking":f["tracking"]}));
    }
    if !by_name.is_empty() {
        return Err(Problem::bad());
    }
    Ok(files)
}
pub async fn upload(
    State(a): State<App>,
    Path(p): Path<String>,
    h: HeaderMap,
    request: Request,
) -> Api<(StatusCode, Json<Value>)> {
    scope(&a, &h, &p).await?;
    let mut input = if h
        .get("content-type")
        .and_then(|h| h.to_str().ok())
        .is_some_and(|h| h.starts_with("multipart/form-data"))
    {
        let mut form = Multipart::from_request(request, &a)
            .await
            .map_err(|_| Problem::bad())?;
        let mut meta = None;
        let mut archive = None;
        while let Some(field) = form.next_field().await.map_err(|_| Problem::bad())? {
            match field.name() {
                Some("manifest") => {
                    meta = Some(
                        serde_json::from_slice::<Value>(
                            &field.bytes().await.map_err(|_| Problem::bad())?,
                        )
                        .map_err(|_| Problem::bad())?,
                    )
                }
                Some("archive") => archive = Some(field.bytes().await.map_err(|_| Problem::bad())?),
                _ => return Err(Problem::bad()),
            }
        }
        let mut meta = meta.ok_or_else(Problem::bad)?;
        let archive = archive.ok_or_else(Problem::bad)?;
        meta["files"] = json!(unzip(&meta, &archive)?);
        meta
    } else {
        Json::<Value>::from_request(request, &a)
            .await
            .map_err(|_| Problem::bad())?
            .0
    };
    let session = ident(str_at(&input, "session_id")?)?.to_string();
    let files = input["files"]
        .as_array_mut()
        .filter(|r| r.len() <= 2048)
        .ok_or_else(Problem::bad)?;
    files.sort_by(|a, b| a["path"].as_str().cmp(&b["path"].as_str()));
    let mut paths = BTreeSet::new();
    let mut total = 0;
    for f in files.iter_mut() {
        let mode = asb_protocol::file_mode(f.get("mode")).map_err(|_| Problem::bad())?;
        f["mode"] = json!(mode);
        let path = str_at(f, "path")?;
        if !relative_path(path) || !paths.insert(path) {
            return Err(Problem::bad());
        }
        let bytes = STANDARD
            .decode(f["base64"].as_str().ok_or_else(Problem::bad)?)
            .map_err(|_| Problem::bad())?;
        total += bytes.len();
        if total > LIMIT || digest(&bytes) != f["sha256"] {
            return Err(Problem::conflict());
        }
    }
    let bytes = serde_json::to_vec(files).unwrap();
    let hash = digest(&bytes);
    let count = files.len();
    let signature =
        digest(serde_json::to_vec(&json!([p, session, hash, input["base_commit"]])).unwrap());
    let step = h
        .get("idempotency-key")
        .and_then(|s| s.to_str().ok())
        .unwrap_or(&signature);
    if step.is_empty() || step.len() > 256 {
        return Err(Problem::bad());
    }
    let mut tx = transaction(&a).await?;
    crate::retention::prepare(&mut tx, &p, &session).await?;
    let existing:Option<Value>=sqlx::query_scalar("SELECT manifest FROM asb_sources WHERE project=$1 AND session=$2 AND (manifest->>'source_key'=$3 OR manifest->>'signature'=$4) ORDER BY created LIMIT 1").bind(&p).bind(&session).bind(step).bind(&signature).fetch_optional(&mut *tx).await?;
    let (id, meta, previous) = if let Some(mut v) = existing {
        if v["signature"] != signature {
            return Err(Problem::conflict());
        }
        let pending = v["delivery"] == "pending";
        for k in ["source_key", "signature", "object_key", "delivery"] {
            v.as_object_mut().unwrap().remove(k);
        }
        if !pending {
            return Ok((StatusCode::OK, data(v)));
        }
        (str_at(&v, "source_id")?.to_owned(), v, true)
    } else {
        let id = new_id();
        let mut meta = json!({"source_id":id,"project_id":p,"session_id":session,"tree_sha256":hash,"file_count":count});
        if let Some(commit) = input["base_commit"].as_str() {
            meta["base_commit"] = json!(commit);
        }
        let mut stored = meta.clone();
        stored["object_key"] = json!(format!("sources/{p}/{id}"));
        stored["source_key"] = json!(step);
        stored["signature"] = json!(signature);
        stored["delivery"] = json!("pending");
        touch(&mut tx, &p, &session, None).await?;
        sqlx::query("INSERT INTO asb_sources(id,project,session,manifest) VALUES($1,$2,$3,$4)")
            .bind(&id)
            .bind(&p)
            .bind(&session)
            .bind(stored)
            .execute(&mut *tx)
            .await?;
        (id, meta, false)
    };
    tx.commit().await?;
    let key = format!("sources/{p}/{id}");
    a.objects.put(&key, bytes).await.map_err(|_| {
        Problem::new(
            503,
            "ObjectUnavailable",
            "Source upload failed",
            "源码上传失败",
        )
    })?;
    let mut tx = transaction(&a).await?;
    let count = sqlx::query(
        "UPDATE asb_sources SET manifest=manifest-'delivery' WHERE id=$1 AND project=$2",
    )
    .bind(&id)
    .bind(&p)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if count == 0 {
        sqlx::query("INSERT INTO asb_gc_objects VALUES($1) ON CONFLICT DO NOTHING")
            .bind(key)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Err(Problem::missing());
    }
    tx.commit().await?;
    Ok((
        if previous {
            StatusCode::OK
        } else {
            StatusCode::CREATED
        },
        data(meta),
    ))
}
