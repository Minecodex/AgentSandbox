use crate::{base::*, operations};
use axum::{
    extract::{Path, State},
    http::HeaderMap,
    response::{
        IntoResponse, Response, Sse,
        sse::{Event, KeepAlive},
    },
};
use serde_json::json;
use std::{convert::Infallible, time::Duration};
pub async fn stream(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
) -> Api<Response> {
    scope(&a, &h, &p).await?;
    operations::record(&a, &p, &id).await?;
    let cursor = h
        .get("last-event-id")
        .and_then(|v| v.to_str().ok())
        .map(|v| v.parse::<usize>())
        .transpose()
        .map_err(|_| Problem::bad())?
        .unwrap_or(0);
    let stream = futures_util::stream::unfold(
        (a, p, id, h, cursor, false),
        |(a, p, id, h, mut sent, done)| async move {
            if done {
                return None;
            }
            loop {
                if scope(&a, &h, &p).await.is_err() {
                    return None;
                }
                let (o, _) = operations::record(&a, &p, &id).await.ok()?;
                let mut text = o["result"]["stdout"].as_str().unwrap_or("").to_owned();
                let live = crate::logs::text(&a, &id, o["terminal_at"].is_null())
                    .await
                    .ok()?;
                if !live.is_empty() {
                    text = live;
                }
                if sent > text.len() || !text.is_char_boundary(sent) {
                    return Some((
                        Ok::<_, Infallible>(
                            Event::default()
                                .event("error")
                                .data("Invalid cursor / 游标无效"),
                        ),
                        (a, p, id, h, sent, true),
                    ));
                }
                if sent < text.len() {
                    let mut end = (sent + 4096).min(text.len());
                    while !text.is_char_boundary(end) {
                        end -= 1;
                    }
                    let value = json!({"content":&text[sent..end],"cursor":end});
                    sent = end;
                    return Some((
                        Ok(Event::default()
                            .event("stdout")
                            .id(sent.to_string())
                            .data(value.to_string())),
                        (a, p, id, h, sent, false),
                    ));
                }
                if !o["terminal_at"].is_null() {
                    return Some((Ok(Event::default().event("end").data(json!({"exit_code":o["result"]["exit_code"],"stderr":o["result"]["stderr"]}).to_string())),(a,p,id,h,sent,true)));
                }
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
        },
    );
    Ok(Sse::new(stream)
        .keep_alive(KeepAlive::default())
        .into_response())
}
