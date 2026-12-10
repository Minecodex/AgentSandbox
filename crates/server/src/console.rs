use crate::{base::*, console_query::*};
use axum::{
    Json,
    extract::{Query, State},
    http::HeaderMap,
};
use serde_json::{Value, json};
use sqlx::Row;

fn paging(q: &Filters) -> Api<(i64, i64)> {
    let number = |key: &str, default: i64| -> Api<i64> {
        q.get(key)
            .map(|v| v.parse().map_err(|_| Problem::bad()))
            .unwrap_or(Ok(default))
    };
    let page = number("page", 1)?;
    let size = number("size", 10)?;
    if !(1..=1000000).contains(&page) || ![5, 10, 25, 50, 100, 250].contains(&size) {
        return Err(Problem::bad());
    }
    Ok((page, size))
}
fn page_info(page: i64, size: i64, total: i64) -> Value {
    let pages = ((total + size - 1) / size).max(1);
    let page = page.min(pages);
    json!({"total":total,"perPage":size,"page":page,"pages":pages,"start":(page-1)*size,"end":(page*size).min(total)})
}
fn operations(q: &Filters, count: bool) -> Api<Sql> {
    let mut sql = Sql::new(if count {
        "SELECT count(*) FROM ("
    } else {
        "SELECT * FROM ("
    });
    sql.push("SELECT 'operation'::text AS kind,o.project,o.id,o.created")
        .push(FROM_OPS);
    op_filters(&mut sql, q)?;
    if val(q, "tab") == "attention" {
        sql.push(" UNION ALL SELECT 'rejection'::text AS kind,r.project,r.id,r.created FROM asb_rejections r JOIN asb_sessions s ON(s.project,s.id)=(r.project,r.session) WHERE (s.touched+interval '7 days'>now() OR asb_session_active(s.project,s.id))");
        rejection_filters(&mut sql, q)?;
    }
    sql.push(") filtered");
    Ok(sql)
}
async fn op_page(
    a: &App,
    q: &Filters,
    page: i64,
    size: i64,
) -> Api<(Vec<Value>, Vec<Value>, Value)> {
    let total: i64 = operations(q, true)?
        .build_query_scalar()
        .fetch_one(&a.db)
        .await?;
    let mut page = page_info(page, size, total);
    let mut sql = operations(q, false)?;
    sql.push(" ORDER BY created DESC,id DESC LIMIT ")
        .push_bind(size)
        .push(" OFFSET ")
        .push_bind(page["start"].as_i64().unwrap());
    let rows = sql.build().fetch_all(&a.db).await?;
    page["keys"] = json!(
        rows.iter()
            .map(|r| r.get::<String, _>("id"))
            .collect::<Vec<_>>()
    );
    let (mut ops, mut rejections) = (vec![], vec![]);
    for row in rows {
        let p: String = row.get("project");
        let id: String = row.get("id");
        if row.get::<String, _>("kind") == "operation" {
            ops.push(crate::operations::read(a, &p, &id).await?);
        } else {
            let v:Value=sqlx::query_scalar("SELECT to_jsonb(r)||jsonb_build_object('session_labels',s.labels) FROM asb_rejections r JOIN asb_sessions s ON(s.project,s.id)=(r.project,r.session) WHERE r.id=$1").bind(id).fetch_one(&a.db).await?;
            rejections.push(crate::timeline::rejection(v));
        }
    }
    Ok((ops, rejections, page))
}
async fn env_page(a: &App, q: &Filters, page: i64, size: i64) -> Api<(Vec<Value>, Value)> {
    let build = |count: bool| {
        let mut s = Sql::new(if count {
            "SELECT count(*)"
        } else {
            "SELECT e.*"
        });
        s.push(" FROM asb_env e WHERE NOT e.history_hidden");
        env_filters(&mut s, q);
        s
    };
    let total: i64 = build(true).build_query_scalar().fetch_one(&a.db).await?;
    let page = page_info(page, size, total);
    let mut sql = build(false);
    sql.push(" ORDER BY e.created DESC,e.id DESC LIMIT ")
        .push_bind(size)
        .push(" OFFSET ")
        .push_bind(page["start"].as_i64().unwrap());
    let rows = sql.build().fetch_all(&a.db).await?;
    Ok((
        rows.iter().map(crate::environments::project_env).collect(),
        page,
    ))
}
async fn session_page(a: &App, q: &Filters, page: i64, size: i64) -> Api<(Vec<Value>, Value)> {
    let build = |count: bool| -> Api<Sql> {
        let mut s = Sql::new(if count {
            "SELECT count(*)"
        } else {
            "SELECT to_jsonb(outer_s)||jsonb_build_object('operation_count',(SELECT count(*) FROM asb_visible_ops xx WHERE(xx.project,xx.session)=(outer_s.project,outer_s.id))) AS value"
        });
        s.push(" FROM asb_sessions outer_s WHERE (outer_s.touched+interval '7 days'>now() OR asb_session_active(outer_s.project,outer_s.id))");
        eq(&mut s, "outer_s.project", val(q, "project"));
        eq(&mut s, "outer_s.id", val(q, "session"));
        s.push(" AND (EXISTS(SELECT 1")
            .push(FROM_OPS)
            .push(" AND(o.project,o.session)=(outer_s.project,outer_s.id)");
        op_filters(&mut s, q)?;
        s.push(") OR EXISTS(SELECT 1 FROM asb_rejections r JOIN asb_sessions s ON(s.project,s.id)=(r.project,r.session) WHERE(r.project,r.session)=(outer_s.project,outer_s.id)");
        rejection_filters(&mut s, q)?;
        s.push(") OR EXISTS(SELECT 1 FROM asb_data_access d JOIN asb_env e ON e.id=d.env JOIN asb_sessions s ON(s.project,s.id)=(d.project,d.session) WHERE(d.project,d.session)=(outer_s.project,outer_s.id)");
        crate::data_access::filters(&mut s, q)?;
        s.push(") OR EXISTS(SELECT 1 FROM asb_env ie JOIN asb_sessions s ON(s.project,s.id)=(ie.project,ie.create_session) WHERE ie.project=outer_s.project AND ie.create_session=outer_s.id");
        contains(
            &mut s,
            &format!("concat(ie.name,' ',ie.id,' ',{TITLE})"),
            val(q, "q"),
        );
        contains(&mut s, TITLE, val(q, "title"));
        let labels = crate::console_query::labels(q, "sessionTags")?;
        if labels != json!([]) {
            s.push(" AND s.labels @> ").push_bind(labels);
        }
        eq(&mut s, "ie.manager", val(q, "manager"));
        eq(&mut s, "ie.node", val(q, "node"));
        if ["sdk", "evidence", "callTags", "state"]
            .iter()
            .any(|k| !val(q, k).is_empty())
        {
            s.push(" AND false");
        }
        s.push("))");
        Ok(s)
    };
    let total: i64 = build(true)?.build_query_scalar().fetch_one(&a.db).await?;
    let page = page_info(page, size, total);
    let mut sql = build(false)?;
    sql.push(" ORDER BY outer_s.touched DESC,outer_s.project,outer_s.id LIMIT ")
        .push_bind(size)
        .push(" OFFSET ")
        .push_bind(page["start"].as_i64().unwrap());
    let rows = sql.build_query_scalar().fetch_all(&a.db).await?;
    Ok((rows, page))
}
async fn templates(a: &App, q: &Filters, page: i64, size: i64) -> Api<(Vec<Value>, Value)> {
    let snapshot = val(q, "tab") == "snapshots";
    let build = |count: bool| {
        let mut s = Sql::new(if count {
            "SELECT count(*)"
        } else {
            "SELECT to_jsonb(t)||jsonb_build_object('source_environment',task.env) AS value"
        });
        s.push(" FROM asb_templates t LEFT JOIN asb_tasks task ON t.kind='snapshot' AND task.id=t.id WHERE true");
        eq(&mut s, "t.project", val(q, "project"));
        eq(
            &mut s,
            "t.kind",
            if snapshot { "snapshot" } else { "template" },
        );
        eq(&mut s, "t.spec->>'runtime'", val(q, "runtime"));
        contains(
            &mut s,
            "concat(t.name,' ',t.id,' ',t.spec->'artifact'->>'ref')",
            val(q, "q"),
        );
        if !snapshot {
            s.push(" AND NOT EXISTS(SELECT 1 FROM asb_templates newer WHERE newer.project=t.project AND newer.name=t.name AND newer.kind='template' AND newer.version>t.version)");
        }
        s
    };
    let total: i64 = build(true).build_query_scalar().fetch_one(&a.db).await?;
    let page = page_info(page, size, total);
    let mut sql = build(false);
    sql.push(" ORDER BY t.created DESC,t.id LIMIT ")
        .push_bind(size)
        .push(" OFFSET ")
        .push_bind(page["start"].as_i64().unwrap());
    Ok((sql.build_query_scalar().fetch_all(&a.db).await?, page))
}
async fn stats(a: &App, project: &str) -> Api<Value> {
    let mut sql = Sql::new(
        "SELECT count(*) AS operations,count(DISTINCT(o.project,o.session)) AS sessions,percentile_cont(0.95) WITHIN GROUP(ORDER BY extract(epoch FROM(o.terminal_at-o.created))*1000) FILTER(WHERE o.terminal_at IS NOT NULL) AS p95_ms,count(*) FILTER(WHERE o.state IN('running','provisioning','unknown')) AS active_operations,count(*) FILTER(WHERE ",
    );
    sql.push(DELIVERY).push(" IN('gap','conflict','pending')) AS pending_evidence,count(*) FILTER(WHERE o.state IN('failed','unknown','timedOut','blocked','error') OR ").push(DELIVERY).push(" IN('gap','conflict') OR(o.created<now()-interval '30 seconds' AND ").push(DELIVERY).push("='pending')) AS attention_operations").push(FROM_OPS);
    eq(&mut sql, "o.project", project);
    let r = sql.build().fetch_one(&a.db).await?;
    let counts:Value=sqlx::query_scalar("SELECT jsonb_build_object('instances',count(*),'instance_jobs',count(*) FILTER(WHERE one_shot),'instance_persistent',count(*) FILTER(WHERE NOT one_shot),'active_sandboxes',count(*) FILTER(WHERE state NOT IN('terminated','failed'))) FROM asb_env WHERE NOT history_hidden AND($1='' OR project=$1)").bind(project).fetch_one(&a.db).await?;
    let mut v = json!({"operations":r.get::<i64,_>("operations"),"sessions":r.get::<i64,_>("sessions"),"p95_ms":r.get::<Option<f64>,_>("p95_ms"),"pending_evidence":r.get::<i64,_>("pending_evidence"),"attention_operations":r.get::<i64,_>("attention_operations"),"active_operations":r.get::<i64,_>("active_operations")});
    v.as_object_mut()
        .unwrap()
        .extend(counts.as_object().unwrap().clone());
    let catalog:Value=sqlx::query_scalar("SELECT jsonb_build_object('templates',count(DISTINCT(project,name)) FILTER(WHERE kind='template'),'snapshots',count(*) FILTER(WHERE kind='snapshot')) FROM asb_templates WHERE($1='' OR project=$1)").bind(project).fetch_one(&a.db).await?;
    v.as_object_mut()
        .unwrap()
        .extend(catalog.as_object().unwrap().clone());
    v["sessions"]=json!(sqlx::query_scalar::<_,i64>("SELECT count(*) FROM asb_sessions s WHERE($1='' OR project=$1) AND(touched+interval '7 days'>now() OR asb_session_active(s.project,s.id))").bind(project).fetch_one(&a.db).await?);
    v["rejections"]=json!(sqlx::query_scalar::<_,i64>("SELECT count(*) FROM asb_rejections r JOIN asb_sessions s ON(s.project,s.id)=(r.project,r.session) WHERE($1='' OR r.project=$1) AND(s.touched+interval '7 days'>now() OR EXISTS(SELECT 1 FROM asb_visible_ops o WHERE(o.project,o.session)=(s.project,s.id)))").bind(project).fetch_one(&a.db).await?);
    Ok(v)
}
fn config_page(out: &mut Value, q: &Filters, page: i64, size: i64, view: &str) {
    let items = out[if view == "projects" {
        "projects"
    } else {
        "managers"
    }]
    .as_array()
    .unwrap();
    let search = val(q, "q").to_lowercase();
    let matches = |v: &str| v.to_lowercase().contains(&search);
    let ids: Vec<_> = items
        .iter()
        .filter(|v| {
            if view == "projects" {
                (val(q, "project").is_empty() || v["id"] == val(q, "project"))
                    && (val(q, "state").is_empty()
                        || (val(q, "state") == "active") == v["enabled"].as_bool().unwrap_or(false))
                    && [
                        v["name"].as_str(),
                        v["id"].as_str(),
                        v["config"]["owner"].as_str(),
                    ]
                    .into_iter()
                    .flatten()
                    .any(matches)
            } else {
                let state = if v["enabled"] == false {
                    "disabled"
                } else if v["heartbeat"].is_null() {
                    "draft"
                } else if v["online"] != true {
                    "offline"
                } else if v["report"]["runtimes"]
                    .as_array()
                    .is_some_and(|rs| !rs.is_empty())
                {
                    "verified"
                } else {
                    "failed"
                };
                let granted = val(q, "project").is_empty()
                    || out["projects"].as_array().unwrap().iter().any(|p| {
                        p["id"] == val(q, "project")
                            && p["config"]["manager_ids"]
                                .as_array()
                                .is_some_and(|ids| ids.contains(&v["id"]))
                    });
                granted
                    && (val(q, "kind").is_empty() || v["kind"] == val(q, "kind"))
                    && (val(q, "state").is_empty() || state == val(q, "state"))
                    && (val(q, "group").is_empty()
                        || v["group_id"] == val(q, "group")
                        || val(q, "group") == "ungrouped" && v["group_id"].is_null())
                    && [
                        v["name"].as_str(),
                        v["id"].as_str(),
                        v["config"]["endpoint"].as_str(),
                    ]
                    .into_iter()
                    .flatten()
                    .any(matches)
            }
        })
        .map(|v| v["id"].clone())
        .collect();
    let bounds = page_info(page, size, ids.len() as i64);
    out["list_ids"] = json!(
        ids.into_iter()
            .skip(bounds["start"].as_u64().unwrap() as usize)
            .take(size as usize)
            .collect::<Vec<_>>()
    );
    out["page"] = bounds;
}
pub async fn load(
    State(a): State<App>,
    h: HeaderMap,
    Query(q): Query<Filters>,
) -> Api<Json<Value>> {
    admin(&a, &h)?;
    let (page, size) = paging(&q)?;
    let view = val(&q, "view");
    let projects = crate::management::projects(State(a.clone()), h.clone())
        .await?
        .0["items"]
        .clone();
    let managers = crate::management::managers(State(a.clone()), h.clone())
        .await?
        .0["items"]
        .clone();
    let groups = if view == "managers" {
        crate::management::groups(State(a.clone()), h).await?.0["items"].clone()
    } else {
        json!([])
    };
    let summary = stats(
        &a,
        if view == "projects" && !val(&q, "record").is_empty() {
            val(&q, "record")
        } else {
            val(&q, "project")
        },
    )
    .await?;
    let mut out = json!({"projects":projects,"managers":managers,"groups":groups,"ops":[],"envs":[],"templates":[],"sessions":[],"rejections":[],"stats":summary,"page":null});
    out["reservations"]=sqlx::query_scalar("SELECT coalesce(jsonb_object_agg(manager,resources),'{}') FROM(SELECT manager,jsonb_build_object('cpu',coalesce(sum((spec->'resources'->>'cpu')::float8),0),'memory_gib',coalesce(sum((spec->'resources'->>'memory_gib')::float8),0),'disk_gib',coalesce(sum((spec->'resources'->>'disk_gib')::float8),0)) AS resources FROM asb_env WHERE state NOT IN('terminated','failed') AND spec->>'mode'='create' GROUP BY manager)held").fetch_one(&a.db).await?;
    match view {
        "traces" => {
            if val(&q, "tab") == "services" {
                out["data_labels"]=json!(sqlx::query_scalar::<_,Value>("SELECT DISTINCT tag FROM asb_data_access d JOIN asb_sessions s ON(s.project,s.id)=(d.project,d.session) CROSS JOIN LATERAL jsonb_array_elements(d.labels)tag WHERE($1='' OR d.project=$1)AND(s.touched+interval '7 days'>now() OR asb_session_active(s.project,s.id))LIMIT 250").bind(val(&q,"project")).fetch_all(&a.db).await?);
            }
            if val(&q, "tab") == "sessions" && val(&q, "session").is_empty() {
                let (s, p) = session_page(&a, &q, page, size).await?;
                out["sessions"] = json!(s);
                out["page"] = p;
            } else {
                let (o, r, p) = op_page(&a, &q, page, size).await?;
                out["ops"] = json!(o);
                out["rejections"] = json!(r);
                out["page"] = p;
                let mut recent = q.clone();
                recent.remove("q");
                recent.remove("state");
                recent.remove("evidence");
                recent.remove("sdk");
                recent.remove("manager");
                recent.remove("node");
                recent.remove("title");
                recent.remove("callTags");
                recent.remove("sessionTags");
                out["sessions"] = json!(session_page(&a, &recent, 1, 25).await?.0);
            }
        }
        "instances" => {
            let (e, p) = env_page(&a, &q, page, size).await?;
            out["envs"] = json!(e);
            out["page"] = p;
        }
        "templates" => {
            let (t, p) = templates(&a, &q, page, size).await?;
            out["templates"] = json!(t);
            out["page"] = p;
        }
        "overview" => {
            let mut recent = Filters::new();
            recent.insert("project".into(), val(&q, "recentProject").into());
            let (mut o, _, _) = op_page(&a, &recent, 1, 10).await?;
            recent.insert("project".into(), val(&q, "attentionProject").into());
            recent.insert("tab".into(), "attention".into());
            let (issues, rejections, _) = op_page(&a, &recent, 1, 10).await?;
            for issue in issues {
                if !o.iter().any(|v| v["operation_id"] == issue["operation_id"]) {
                    o.push(issue);
                }
            }
            out["ops"] = json!(o);
            out["rejections"] = json!(rejections);
            out["envs"]=json!(sqlx::query("SELECT e.* FROM asb_env e WHERE NOT history_hidden AND e.state NOT IN('terminated','failed') ORDER BY e.created DESC LIMIT 1000").fetch_all(&a.db).await?.iter().map(crate::environments::project_env).collect::<Vec<_>>());
        }
        "sdk" | "projects" | "managers" => {
            let mut active = q.clone();
            active.insert("state".into(), "running".into());
            active.remove("q");
            active.remove("manager");
            out["envs"] = json!(env_page(&a, &active, 1, 250).await?.0);
            if view == "sdk" && val(&q, "tab") == "receipts" {
                let (o, r, p) = op_page(&a, &q, page, size).await?;
                out["ops"] = json!(o);
                out["rejections"] = json!(r);
                out["page"] = p;
            }
            if view == "sdk" {
                let mut templates_q = q.clone();
                templates_q.remove("tab");
                out["templates"] = json!(templates(&a, &templates_q, 1, 250).await?.0);
            }
        }
        _ => return Err(Problem::bad()),
    }
    if matches!(view, "projects" | "managers") && val(&q, "record").is_empty() {
        config_page(&mut out, &q, page, size, view);
    }
    let record = val(&q, "record");
    if view == "instances" && !record.is_empty() && record != "new" {
        let rows=sqlx::query("SELECT e.* FROM asb_env e WHERE e.id=$1 AND NOT history_hidden AND($2='' OR e.project=$2)").bind(record).bind(val(&q,"project")).fetch_all(&a.db).await?;
        out["envs"] = json!(
            rows.iter()
                .map(crate::environments::project_env)
                .collect::<Vec<_>>()
        );
        let mut associated = Filters::new();
        associated.insert("project".into(), val(&q, "project").into());
        let mut sql = Sql::new("SELECT o.id,o.project");
        sql.push(FROM_OPS);
        eq(&mut sql, "o.env", record);
        sql.push(" ORDER BY o.created DESC LIMIT 25");
        let mut ops = vec![];
        for row in sql.build().fetch_all(&a.db).await? {
            ops.push(crate::operations::read(&a, row.get("project"), row.get("id")).await?);
        }
        out["ops"] = json!(ops);
    }
    if view == "instances" && !record.is_empty() && record != "new" {
        out["templates"]=json!(sqlx::query_scalar::<_,Value>("SELECT to_jsonb(t)||jsonb_build_object('source_environment',task.env) FROM asb_templates t JOIN asb_tasks task ON task.id=t.id WHERE task.env=$1 AND t.kind='snapshot' AND($2='' OR t.project=$2) ORDER BY t.created DESC LIMIT 50").bind(record).bind(val(&q,"project")).fetch_all(&a.db).await?);
    }
    if view == "traces" && !record.is_empty() {
        if let Some(p) = sqlx::query_scalar::<_, String>(
            "SELECT project FROM asb_visible_ops WHERE id=$1 AND($2='' OR project=$2)",
        )
        .bind(record)
        .bind(val(&q, "project"))
        .fetch_optional(&a.db)
        .await?
        {
            out["ops"] = json!([crate::operations::read(&a, &p, record).await?]);
        }
    }
    if let Some(reference) = q.get("template") {
        let t: Option<Value> = sqlx::query_scalar(
            "SELECT to_jsonb(t) FROM asb_templates t WHERE id=$1 AND($2='' OR project=$2)",
        )
        .bind(reference)
        .bind(val(&q, "project"))
        .fetch_optional(&a.db)
        .await?;
        if let Some(t) = t {
            out["templates"].as_array_mut().unwrap().push(t);
        }
    }
    Ok(data(out))
}
