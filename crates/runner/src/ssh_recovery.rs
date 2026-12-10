use serde_json::{Value, json};
fn iso(ts: i64) -> String {
    chrono::DateTime::<chrono::Utc>::from_timestamp_millis(ts)
        .expect("wall clock timestamp")
        .to_rfc3339()
}
/// Each call records at most one real observation. Time spent offline never manufactures additional attempts.
pub fn inspect(prior: Option<Value>, channel: &str, ts: i64, exit: Option<i64>) -> (Value, Value) {
    let mut state = prior.unwrap_or_else(
        || json!({"due":ts+1000,"checking":false,"completed":0,"lost_at":iso(ts),"attempts":[]}),
    );
    let mut count = state["completed"].as_u64().unwrap_or(0);
    if count < 5 && ts >= state["due"].as_i64().unwrap_or(ts) {
        if state["checking"] == true {
            let row = state["attempts"]
                .as_array_mut()
                .unwrap()
                .last_mut()
                .unwrap();
            row["finished_at"] = json!(iso(ts));
            row["result"] = json!(if exit.is_some() { "found" } else { "timed_out" });
            count += 1;
            state["completed"] = json!(count);
            state["checking"] = json!(false);
            state["due"] = json!(ts + (1000i64 << count));
        } else {
            state["attempts"].as_array_mut().unwrap().push(json!({"number":count+1,"started_at":iso(ts),"deadline":iso(ts+1000),"finished_at":null,"result":"checking"}));
            state["checking"] = json!(true);
            state["due"] = json!(ts + 1000);
        }
    }
    let view = json!({"channel_id":channel,"lost_at":state["lost_at"],"next_check_at":if count>=5{Value::Null}else{json!(iso(state["due"].as_i64().unwrap_or(ts)))},"attempts":state["attempts"]});
    (state, view)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn five_actual_timeouts_and_no_backfilled_retries() {
        let (mut s, mut now) = (None, 0i64);
        let mut done = false;
        for i in 0..12 {
            let (next, v) = inspect(s, "channel", now, None);
            if i == 1 {
                assert_eq!(v["attempts"].as_array().unwrap().len(), 1);
            }
            if next["completed"] == 5 {
                assert!(v["next_check_at"].is_null());
                assert!(
                    v["attempts"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .all(|r| r["result"] == "timed_out")
                );
                done = true;
                break;
            }
            now = if i == 0 {
                900_000
            } else {
                next["due"].as_i64().unwrap()
            };
            s = Some(next);
        }
        assert!(done);
    }
}
