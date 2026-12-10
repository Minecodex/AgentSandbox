use crate::base::*;
use serde_json::{Value, json};
use sqlx::Row;
use std::collections::BTreeSet;
pub async fn projection(a: &App, op: &str, result: &Value) -> Api<Value> {
    let meta =
        sqlx::query("SELECT required_evidence,capture_gaps FROM asb_visible_ops WHERE id=$1")
            .bind(op)
            .fetch_one(&a.db)
            .await?;
    let mut gaps: Value = meta.get("capture_gaps");
    if result["diff_complete"] == false {
        if let Some(g) = gaps.as_array_mut() {
            g.push(json!({"source":"workspace","reason":"captureLimit"}));
        }
    }
    let rows=sqlx::query("SELECT s.source,s.tail,coalesce(array_agg(o.seq ORDER BY o.seq) FILTER(WHERE o.indexed),'{}'::bigint[]) received,(s.conflict OR coalesce(bool_or(o.conflict),false)) conflict,max(o.seq) largest FROM asb_streams s LEFT JOIN asb_outbox o USING(op,source) WHERE s.op=$1 GROUP BY s.source,s.tail,s.conflict ORDER BY s.source").bind(op).fetch_all(&a.db).await?;
    let mut streams = vec![];
    let (mut conflict, mut gap, mut pending) = (false, false, false);
    for r in rows {
        let values: BTreeSet<i64> = r.get::<Vec<i64>, _>("received").into_iter().collect();
        let tail: Option<i64> = r.get("tail");
        let max = values.last().copied().unwrap_or(0);
        let mut mark = 0;
        while values.contains(&(mark + 1)) {
            mark += 1;
        }
        conflict |= r.get::<bool, _>("conflict")
            || tail
                .zip(r.get::<Option<i64>, _>("largest"))
                .is_some_and(|(a, b)| b > a);
        gap |= max > mark;
        pending |= tail.is_none_or(|n| mark < n);
        streams.push(json!({"source":r.get::<String,_>("source"),"received":values.len(),"watermark":mark,"final":tail,"missing":(mark+1..=max).filter(|n|!values.contains(n)).take(256).collect::<Vec<_>>()}));
    }
    let material_pending: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM asb_materials WHERE op=$1 AND NOT verified)",
    )
    .bind(op)
    .fetch_one(&a.db)
    .await?;
    let delivery_state = if conflict {
        "conflict"
    } else if gap {
        "gap"
    } else if pending || material_pending {
        "pending"
    } else {
        "complete"
    };
    let state = if conflict {
        "conflict"
    } else if gap {
        "gap"
    } else if pending || material_pending {
        "pending"
    } else if result["source"] == "policy"
        || result["state"] == "error"
        || gaps.as_array().is_some_and(|v| !v.is_empty())
    {
        "partial"
    } else {
        "complete"
    };
    let coverage = if gaps.as_array().is_some_and(|v| !v.is_empty()) {
        "limited"
    } else {
        "full"
    };
    sqlx::query("INSERT INTO asb_observation_projection(op,delivery_state,coverage_state) VALUES($1,$2,$3) ON CONFLICT(op) DO UPDATE SET delivery_state=excluded.delivery_state,coverage_state=excluded.coverage_state,checked_at=now()")
        .bind(op).bind(delivery_state).bind(coverage).execute(&a.db).await?;
    Ok(
        json!({"state":state,"delivery_state":delivery_state,"coverage_state":if gaps.as_array().is_some_and(|v|!v.is_empty()){"limited"}else{"full"},"streams":streams,"required_evidence":meta.get::<Value,_>("required_evidence"),"coverage_gaps":gaps}),
    )
}
pub async fn seal(tx: &mut Tx<'_>, op: &str, source: &str, tail: i64) -> Api<()> {
    if !(0..=100000).contains(&tail) {
        return Err(Problem::bad());
    }
    sqlx::query("INSERT INTO asb_streams(op,source,tail) VALUES($1,$2,$3) ON CONFLICT(op,source) DO UPDATE SET conflict=asb_streams.conflict OR (asb_streams.tail IS NOT NULL AND asb_streams.tail<>excluded.tail),tail=coalesce(asb_streams.tail,excluded.tail)").bind(op).bind(source).bind(tail).execute(&mut **tx).await?;
    sqlx::query("INSERT INTO asb_observation_projection(op,delivery_state) SELECT $1,CASE WHEN conflict THEN 'conflict' ELSE 'pending' END FROM asb_streams ss WHERE op=$1 AND source=$2 AND(conflict OR tail IS NULL OR tail<>(SELECT count(*) FROM asb_outbox o WHERE o.op=$1 AND o.source=$2 AND o.indexed)) ON CONFLICT(op) DO UPDATE SET delivery_state=excluded.delivery_state,checked_at=now()")
        .bind(op).bind(source).execute(&mut **tx).await?;
    Ok(())
}
pub async fn material(tx: &mut Tx<'_>, op: &str, mut change: Value) -> Api<Value> {
    let bytes = serde_json::to_vec(&change).unwrap();
    let sha = asb_protocol::digest(&bytes);
    sqlx::query("INSERT INTO asb_materials(op,sha,body) VALUES($1,$2,$3) ON CONFLICT DO NOTHING")
        .bind(op)
        .bind(&sha)
        .bind(bytes)
        .execute(&mut **tx)
        .await?;
    change["artifact_sha256"] = json!(sha);
    Ok(change)
}
pub async fn export_one(a: &App) -> Api<()> {
    let row=sqlx::query("SELECT m.op,m.sha,m.body,o.project FROM asb_materials m JOIN asb_visible_ops o ON o.id=m.op WHERE NOT m.verified LIMIT 1").fetch_optional(&a.db).await?;
    if let Some(r) = row {
        let op: &str = r.get("op");
        let sha: &str = r.get("sha");
        let key = format!("evidence/{}/{op}/{sha}", r.get::<String, _>("project"));
        a.objects.put(&key, r.get("body")).await.map_err(|_| {
            Problem::new(
                503,
                "MaterialPending",
                "Evidence upload pending",
                "证据材料待上传",
            )
        })?;
        let verified = a
            .objects
            .get(&key)
            .await
            .is_ok_and(|b| asb_protocol::digest(b) == sha);
        let mut tx = transaction(a).await?;
        if verified {
            let n = sqlx::query(
                "UPDATE asb_materials SET verified=true,verified_at=coalesce(verified_at,now()),body=NULL WHERE op=$1 AND sha=$2",
            )
            .bind(op)
            .bind(sha)
            .execute(&mut *tx)
            .await?
            .rows_affected();
            if n == 0 {
                sqlx::query("INSERT INTO asb_gc_objects VALUES($1) ON CONFLICT DO NOTHING")
                    .bind(key)
                    .execute(&mut *tx)
                    .await?;
            }
        }
        tx.commit().await?;
    }
    Ok(())
}

pub async fn index_batch(a: &App) -> Api<()> {
    let mut tx = a.db.begin().await?;
    let changed:Vec<String>=sqlx::query_scalar("WITH batch AS (SELECT op,source,seq,body FROM asb_outbox WHERE NOT indexed ORDER BY op,source,seq LIMIT 128 FOR UPDATE SKIP LOCKED), ins AS (INSERT INTO asb_events SELECT * FROM batch ON CONFLICT DO NOTHING) UPDATE asb_outbox o SET indexed=true,indexed_at=coalesce(o.indexed_at,now()) FROM batch b WHERE (o.op,o.source,o.seq)=(b.op,b.source,b.seq) RETURNING o.op").fetch_all(&mut *tx).await?;
    tx.commit().await?;
    for op in changed.into_iter().collect::<BTreeSet<_>>() {
        refresh_one(a, &op).await?;
    }
    Ok(())
}
async fn refresh_one(a: &App, op: &str) -> Api<()> {
    let result:Option<Value>=sqlx::query_scalar("SELECT jsonb_build_object('state',result->'state','source',result->'source','diff_complete',result->'diff_complete') FROM asb_visible_ops WHERE id=$1 AND attempt IS NOT NULL").bind(op).fetch_optional(&a.db).await?;
    if let Some(v) = result {
        projection(a, op, &v).await?;
    }
    Ok(())
}
pub async fn refresh_projections(a: &App) -> Api<()> {
    let ids:Vec<String>=sqlx::query_scalar("SELECT o.id FROM asb_visible_ops o LEFT JOIN asb_observation_projection p ON p.op=o.id WHERE o.attempt IS NOT NULL AND o.state NOT IN('waiting','blocked','timedOut','queue_cancelled') AND(p.op IS NULL OR p.delivery_state='pending' AND p.checked_at<now()-interval '2 seconds') ORDER BY p.checked_at NULLS FIRST LIMIT 32").fetch_all(&a.db).await?;
    for op in ids {
        refresh_one(a, &op).await?;
    }
    Ok(())
}
