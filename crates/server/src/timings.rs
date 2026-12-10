use crate::base::*;
use chrono::{DateTime, Utc};
use serde_json::{Value, json};
use sqlx::Row;
type At = Option<DateTime<Utc>>;
fn phase(name: &str, start: At, end: At, finished: bool, clock: &str) -> Value {
    let duration = start.zip(end).map(|(a, b)| (b - a).num_milliseconds());
    json!({"name":name,"started_at":start,"ended_at":end,"duration_ms":duration.filter(|n|*n>=0),"state":if start.is_none(){"unavailable"}else if duration.is_some_and(|n|n<0){"clock_adjustment"}else if finished&&end.is_some(){"complete"}else{"pending"},"clock_domain":clock})
}
pub async fn read(a: &App, p: &str, id: &str, delivery: &Value) -> Api<Value> {
    let r=sqlx::query("SELECT o.created,o.started,o.ended,o.terminal_at,e.created AS environment_created,e.ready_confirmed_at,e.object_confirmed_at,e.ready_at,(SELECT min(first_claimed_at) FROM asb_tasks WHERE op=o.id AND kind='run') AS claimed,(SELECT max(ready) FROM asb_files WHERE op=o.id) AS files_ready,(SELECT count(*) FROM asb_files WHERE op=o.id AND state IN ('pending','staged')) AS files_pending,(SELECT max(indexed_at) FROM asb_outbox WHERE op=o.id) AS indexed,(SELECT max(verified_at) FROM asb_materials WHERE op=o.id) AS verified FROM asb_visible_ops o JOIN asb_env e ON e.id=o.env WHERE o.id=$1 AND o.project=$2")
        .bind(id).bind(p).fetch_one(&a.db).await?;
    let accepted: At = Some(r.get("created"));
    let terminal: At = r.get("terminal_at");
    let ready: At = r.get("ready_confirmed_at");
    let claimed: At = r.get("claimed");
    let reused = ready.zip(accepted).is_some_and(|(r, a)| r <= a);
    let ready = if reused { accepted } else { ready };
    let files_done = r.get::<i64, _>("files_pending") == 0;
    let evidence_done = delivery["delivery_state"] == "complete";
    let evidence_end: [At; 2] = [r.get("indexed"), r.get("verified")];
    let index_end = evidence_end.into_iter().flatten().max().or(terminal);
    let mut phases = vec![
        phase(
            "environment_ready",
            accepted,
            ready,
            ready.is_some(),
            "server",
        ),
        phase(
            "queue_and_dispatch",
            ready.or(accepted),
            claimed,
            claimed.is_some(),
            "server",
        ),
        phase(
            "command_confirmation",
            claimed,
            terminal,
            terminal.is_some(),
            "server",
        ),
        phase(
            "output_delivery",
            terminal,
            if files_done {
                r.get::<At, _>("files_ready").or(terminal)
            } else {
                None
            },
            files_done,
            "server",
        ),
        phase(
            "evidence_delivery",
            terminal,
            if evidence_done { index_end } else { None },
            evidence_done,
            "server",
        ),
        phase(
            "native_execution",
            r.get("started"),
            r.get("ended"),
            r.get::<At, _>("ended").is_some(),
            "executor",
        ),
    ];
    phases[0]["reused"] = json!(reused);
    Ok(
        json!({"total_ms":accepted.zip(terminal).map(|(s,e)|(e-s).num_milliseconds().max(0)),"phases":phases,"delivery_overlaps":true,"native_clock_independent":true}),
    )
}
