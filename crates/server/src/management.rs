use crate::base::*;
use asb_protocol::digest;
use axum::{
    Json,
    extract::{Path, Query, State},
    http::HeaderMap,
};
use serde_json::{Value, json};
use sqlx::Row;
type Reply = Api<Json<Value>>;
pub async fn projects(State(a): State<App>, h: HeaderMap) -> Reply {
    admin(&a, &h)?;
    let rows: Vec<Value> =
        sqlx::query_scalar("SELECT to_jsonb(p) || jsonb_build_object(
            'active_keys',(SELECT count(*) FROM asb_tokens WHERE project=p.id AND enabled),
 'total_sandboxes',(SELECT count(*) FROM asb_env WHERE project=p.id AND NOT history_hidden),
 'total_operations',(SELECT count(*) FROM asb_visible_ops WHERE project=p.id),
 'reserved_memory_gib',(SELECT coalesce(sum((spec->'resources'->>'memory_gib')::float8),0) FROM asb_env WHERE project=p.id AND spec->>'mode'='create' AND state NOT IN('terminated','failed')),
 'reserved_disk_gib',(SELECT coalesce(sum((spec->'resources'->>'disk_gib')::float8),0) FROM asb_env WHERE project=p.id AND spec->>'mode'='create' AND state NOT IN('terminated','failed')),
            'active_sandboxes',(SELECT count(*) FROM asb_env WHERE project=p.id AND state NOT IN ('terminated','failed')),
            'active_operations',(SELECT count(*) FROM asb_ops WHERE project=p.id AND state IN ('running','provisioning','unknown')),
            'reserved_cpu',(SELECT coalesce(sum((spec->'resources'->>'cpu')::float8),0) FROM asb_env WHERE project=p.id AND spec->>'mode'='create' AND state NOT IN ('terminated','failed')))
            FROM asb_projects p ORDER BY name,id")
            .fetch_all(&a.db)
            .await?;
    Ok(data(json!({"items":rows})))
}
pub async fn save_project(State(a): State<App>, h: HeaderMap, Json(v): Json<Value>) -> Reply {
    admin(&a, &h)?;
    let id = ident(str_at(&v, "id")?)?;
    let name = str_at(&v, "name")?;
    let cfg = v.get("config").cloned().unwrap_or(json!({}));
    crate::validation::project(&cfg)?;
    let mut tx = transaction(&a).await?;
    sqlx::query("INSERT INTO asb_projects(id,name,enabled,config) VALUES ($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET name=excluded.name,config=excluded.config,enabled=excluded.enabled")
        .bind(id).bind(name).bind(v["enabled"].as_bool().unwrap_or(true)).bind(cfg).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(data(json!({"id":id})))
}
pub async fn new_key(State(a): State<App>, Path(p): Path<String>, h: HeaderMap) -> Reply {
    admin(&a, &h)?;
    let token = text_secret();
    let id = asb_protocol::new_id();
    sqlx::query("INSERT INTO asb_tokens(id,project,digest) VALUES($1,$2,$3)")
        .bind(&id)
        .bind(p)
        .bind(digest(token.as_bytes()))
        .execute(&a.db)
        .await?;
    Ok(data(json!({"id":id,"token":token})))
}
pub async fn keys(State(a): State<App>, Path(p): Path<String>, h: HeaderMap) -> Reply {
    admin(&a, &h)?;
    let items:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',id,'enabled',enabled) FROM asb_tokens WHERE project=$1 ORDER BY id").bind(p).fetch_all(&a.db).await?;
    Ok(data(json!({"items":items})))
}
pub async fn revoke(
    State(a): State<App>,
    Path((p, k)): Path<(String, String)>,
    h: HeaderMap,
) -> Reply {
    admin(&a, &h)?;
    let mut tx = transaction(&a).await?;
    sqlx::query("UPDATE asb_tokens SET enabled=false WHERE project=$1 AND id=$2")
        .bind(p)
        .bind(k)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(data(json!({"enabled":false})))
}
pub async fn groups(State(a): State<App>, h: HeaderMap) -> Reply {
    admin(&a, &h)?;
    let items: Vec<Value> =
        sqlx::query_scalar("SELECT to_jsonb(g) FROM asb_manager_groups g ORDER BY name,id")
            .fetch_all(&a.db)
            .await?;
    Ok(data(json!({"items":items})))
}
pub async fn new_group(State(a): State<App>, h: HeaderMap, Json(v): Json<Value>) -> Reply {
    admin(&a, &h)?;
    let name = str_at(&v, "name")?.trim();
    if name.chars().count() > 80 {
        return Err(Problem::bad());
    }
    let id = asb_protocol::new_id();
    sqlx::query("INSERT INTO asb_manager_groups(id,name) VALUES($1,$2)")
        .bind(&id)
        .bind(name)
        .execute(&a.db)
        .await?;
    Ok(data(json!({"id":id,"name":name})))
}
pub async fn managers(State(a): State<App>, h: HeaderMap) -> Reply {
    admin(&a, &h)?;
    let items:Vec<Value>=sqlx::query_scalar("SELECT (to_jsonb(m)-'fingerprint')||jsonb_build_object('online',coalesce(heartbeat>now()-interval '30 seconds',false)) FROM asb_managers m ORDER BY name,id").fetch_all(&a.db).await?;
    Ok(data(json!({"items":items})))
}
pub async fn save_manager(State(a): State<App>, h: HeaderMap, Json(v): Json<Value>) -> Reply {
    admin(&a, &h)?;
    let id = ident(str_at(&v, "id")?)?;
    let name = str_at(&v, "name")?;
    let kind = str_at(&v, "kind")?;
    let fingerprint = match v["fingerprint"].as_str() {
        Some(value) => value.to_ascii_lowercase(),
        None => sqlx::query_scalar::<_, String>("SELECT fingerprint FROM asb_managers WHERE id=$1")
            .bind(id)
            .fetch_optional(&a.db)
            .await?
            .ok_or_else(Problem::bad)?,
    };
    if ![
        "docker",
        "kubernetes",
        "local",
        "ssh",
        "firecracker",
        "windows",
    ]
    .contains(&kind)
        || fingerprint.len() != 64
        || !fingerprint.bytes().all(|c| c.is_ascii_hexdigit())
    {
        return Err(Problem::bad());
    }
    let mut tx = transaction(&a).await?;
    let cfg = v.get("config").cloned().unwrap_or(json!({}));
    crate::validation::manager(&cfg)?;
    let group = match v.get("group_id") {
        None | Some(Value::Null) => None,
        Some(value) => {
            let id = ident(value.as_str().ok_or_else(Problem::bad)?)?;
            let found: bool =
                sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM asb_manager_groups WHERE id=$1)")
                    .bind(id)
                    .fetch_one(&mut *tx)
                    .await?;
            if !found {
                return Err(Problem::bad());
            }
            Some(id)
        }
    };
    let active: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM asb_env WHERE manager=$1 AND state<>'terminated' AND NOT(state='failed' AND native IS NULL))",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    let changed:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM asb_managers WHERE id=$1 AND (fingerprint<>$2 OR kind<>$3 OR config<>$4))").bind(id).bind(&fingerprint).bind(kind).bind(&cfg).fetch_one(&mut *tx).await?;
    let has_volumes: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM asb_volumes WHERE manager=$1 AND state<>'deleted')",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if has_volumes && changed {
        let prior = sqlx::query("SELECT fingerprint,kind,config FROM asb_managers WHERE id=$1")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        if prior.get::<String, _>("fingerprint") != fingerprint
            || prior.get::<String, _>("kind") != kind
            || !crate::volumes::same_connection(&prior.get("config"), &cfg)
        {
            return Err(Problem::new(
                409,
                "ManagerHasVolumes",
                "Migrate retained volumes before changing the manager connection identity",
                "更换管理器连接身份前，请先显式迁移保留的工作区卷",
            ));
        }
    }
    if active && changed {
        return Err(Problem::conflict());
    }
    sqlx::query("INSERT INTO asb_managers(id,name,kind,fingerprint,config,enabled) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO UPDATE SET name=excluded.name,enabled=excluded.enabled,config=excluded.config,kind=excluded.kind,fingerprint=excluded.fingerprint,revision=asb_managers.revision+CASE WHEN $7 THEN 1 ELSE 0 END,heartbeat=CASE WHEN $7 THEN NULL ELSE asb_managers.heartbeat END")
        .bind(id).bind(name).bind(kind).bind(fingerprint).bind(cfg).bind(v["enabled"].as_bool().unwrap_or(true)).bind(changed).execute(&mut *tx).await?;
    if has_volumes && changed {
        sqlx::query("UPDATE asb_volumes SET revision=(SELECT revision FROM asb_managers WHERE id=$1),leased_until=NULL WHERE manager=$1 AND state<>'deleted'").bind(id).execute(&mut *tx).await?;
    }
    if v.get("group_id").is_some() {
        sqlx::query("UPDATE asb_managers SET group_id=$2 WHERE id=$1")
            .bind(id)
            .bind(group)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(data(json!({"id":id})))
}
pub async fn capabilities(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
) -> Reply {
    scope(&a, &h, &p).await?;
    let mut v:Value=sqlx::query_scalar("SELECT jsonb_build_object('manager_id',m.id,'revision',m.revision,'adapter','native','verified_runtimes',CASE WHEN m.enabled AND m.heartbeat>now()-interval '30 seconds' THEN coalesce(m.report->'runtimes','[]') ELSE '[]'::jsonb END,'capabilities',coalesce(m.report->'capabilities','{}'),'nodes',coalesce(m.report->'nodes','[]')) FROM asb_managers m JOIN asb_projects p ON p.id=$1 WHERE m.id=$2 AND (p.config->'manager_ids') ? m.id").bind(p).bind(id).fetch_one(&a.db).await?;
    let caps = &v["capabilities"];
    let rows:Vec<_>=v["verified_runtimes"].as_array().into_iter().flatten().map(|r|json!({"runtime":r,"workspace_diff":caps["workspace_diff"]==true,"egress_destination":caps["egress_destination"]==true,"query_command":caps["interrupt"]==true,"output_files":caps["files"]==true,"enforced_run_timeout":caps["interrupt"]==true})).collect();
    v["capture_by_runtime"] = json!(rows);
    Ok(data(v))
}
pub async fn templates(
    State(a): State<App>,
    Path(p): Path<String>,
    h: HeaderMap,
    Query(q): Query<std::collections::BTreeMap<String, String>>,
) -> Reply {
    scope(&a, &h, &p).await?;
    let page = crate::pages::Page::parse(&q)?;
    let mut rows:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(t)||jsonb_build_object('source_environment',s.env) FROM asb_templates t LEFT JOIN asb_tasks s ON t.kind='snapshot' AND s.id=t.id WHERE t.project=$1 AND($2='' OR t.name=$2) AND($3='' OR(t.created,t.id)<(SELECT created,id FROM asb_templates WHERE id=$3 AND project=$1)) ORDER BY t.created DESC,t.id DESC LIMIT $4")
 .bind(&p).bind(crate::pages::filter(&q,"name")).bind(&page.cursor).bind(page.limit+1).fetch_all(&a.db).await?;
    let more = rows.len() > page.limit as usize;
    if more {
        rows.pop();
    }
    let next = if more {
        rows.last()
            .and_then(|v| v["id"].as_str())
            .map(str::to_owned)
    } else {
        None
    };
    Ok(data(json!({"items":rows,"next_cursor":next})))
}
pub async fn template(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
) -> Reply {
    scope(&a, &h, &p).await?;
    Ok(data(
        sqlx::query_scalar("SELECT to_jsonb(t) FROM asb_templates t WHERE project=$1 AND id=$2")
            .bind(p)
            .bind(id)
            .fetch_one(&a.db)
            .await?,
    ))
}
pub async fn delete_template(
    State(a): State<App>,
    Path((p, id)): Path<(String, String)>,
    h: HeaderMap,
) -> Reply {
    scope(&a, &h, &p).await?;
    let used: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM asb_warm_configs WHERE project=$1 AND template_id=$2)",
    )
    .bind(&p)
    .bind(&id)
    .fetch_one(&a.db)
    .await?;
    if used {
        return Err(Problem::new(
            409,
            "TemplateInUse",
            "Remove or repoint the prewarm configuration before deleting its template",
            "请先删除或调整预热配置，再删除其模板版本",
        ));
    }
    let rows = sqlx::query("DELETE FROM asb_templates WHERE project=$1 AND id=$2")
        .bind(p)
        .bind(id)
        .execute(&a.db)
        .await?
        .rows_affected();
    if rows == 0 {
        return Err(Problem::missing());
    }
    Ok(data(json!({"deleted":true})))
}
pub async fn new_template(
    State(a): State<App>,
    Path(p): Path<String>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Reply {
    scope(&a, &h, &p).await?;
    let mut tx = transaction(&a).await?;
    let name = str_at(&v, "name")?;
    if name.trim().is_empty() || name.len() > 160 {
        return Err(Problem::bad());
    }
    sqlx::query("SELECT id FROM asb_projects WHERE id=$1 AND enabled FOR UPDATE")
        .bind(&p)
        .fetch_one(&mut *tx)
        .await?;
    let id = asb_protocol::new_id();
    let spec = v
        .get("spec")
        .filter(|s| s.is_object())
        .ok_or_else(Problem::bad)?;
    asb_protocol::validate_target(spec).map_err(|_| Problem::bad())?;
    if spec["mode"] == "connect" {
        return Err(Problem::bad());
    }
    sqlx::query("INSERT INTO asb_templates(id,project,name,version,kind,spec) SELECT $1,$2,$3,coalesce(max(version),0)+1,'template',$4 FROM asb_templates WHERE project=$2 AND name=$3")
        .bind(&id).bind(p).bind(name).bind(spec).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(data(json!({"id":id})))
}
