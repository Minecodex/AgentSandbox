use crate::base::*;

/// Retire an expired generation before a fresh request can reuse its business session ID.
pub async fn prepare(tx: &mut Tx<'_>, p: &str, s: &str) -> Api<()> {
    session_lock(tx, p, s).await?;
    let expired: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM asb_sessions s WHERE s.project=$1 AND s.id=$2 AND s.touched+interval '7 days'<=now() AND NOT asb_session_active(s.project,s.id))")
        .bind(p).bind(s).fetch_one(&mut **tx).await?;
    if expired {
        retire(tx, p, s).await?;
    }
    Ok(())
}

pub async fn retire(tx: &mut Tx<'_>, p: &str, s: &str) -> Api<()> {
    session_lock(tx, p, s).await?;
    let eligible:Option<bool>=sqlx::query_scalar("SELECT touched+interval '7 days'<=now() AND NOT asb_session_active(project,id) FROM asb_sessions WHERE project=$1 AND id=$2 FOR UPDATE").bind(p).bind(s).fetch_optional(&mut **tx).await?;
    if eligible != Some(true) {
        return Ok(());
    }
    sqlx::query("INSERT INTO asb_tasks(id,env,manager,kind,payload) SELECT 'purge/'||(step->>'command_id'),e.id,e.manager,'purge',jsonb_build_object('attempt',step->>'command_id','guest_live',e.state<>'terminated') FROM asb_env e CROSS JOIN LATERAL jsonb_array_elements(e.initialization->'steps')step WHERE e.project=$1 AND e.create_session=$2 ON CONFLICT DO NOTHING").bind(p).bind(s).execute(&mut **tx).await?;
    sqlx::query("UPDATE asb_env SET create_session=NULL,create_trace=NULL,initialization='{\"state\":\"expired\",\"steps\":[]}',spec=spec-'initialization' WHERE project=$1 AND create_session=$2").bind(p).bind(s).execute(&mut **tx).await?;
    let environments: Vec<String> =
        sqlx::query_scalar("SELECT DISTINCT env FROM asb_ops WHERE project=$1 AND session=$2")
            .bind(p)
            .bind(s)
            .fetch_all(&mut **tx)
            .await?;
    sqlx::query("UPDATE asb_env e SET spec=spec-'workspace_source' FROM asb_sources r WHERE e.project=$1 AND r.project=$1 AND r.session=$2 AND e.spec->'workspace_source'->>'source_id'=r.id").bind(p).bind(s).execute(&mut **tx).await?;
    sqlx::query("INSERT INTO asb_gc_objects SELECT 'evidence/'||o.project||'/'||o.id||'/'||m.sha FROM asb_materials m JOIN asb_ops o ON o.id=m.op WHERE o.project=$1 AND o.session=$2 ON CONFLICT DO NOTHING").bind(p).bind(s).execute(&mut **tx).await?;
    sqlx::query("INSERT INTO asb_tasks(id,env,manager,kind,payload) SELECT 'purge/'||o.attempt,o.env,e.manager,'purge',jsonb_build_object('attempt',o.attempt,'guest_live',e.state<>'terminated') FROM asb_ops o JOIN asb_env e ON e.id=o.env WHERE o.project=$1 AND o.session=$2 AND e.native IS NOT NULL ON CONFLICT DO NOTHING").bind(p).bind(s).execute(&mut **tx).await?;
    sqlx::query("DELETE FROM asb_templates t USING asb_sources s WHERE t.kind='snapshot' AND t.id=s.id AND s.project=$1 AND s.session=$2").bind(p).bind(s).execute(&mut **tx).await?;
    sqlx::query("INSERT INTO asb_gc_objects SELECT 'outputs/'||o.project||'/'||o.id||'/'||f.id FROM asb_files f JOIN asb_ops o ON o.id=f.op WHERE o.project=$1 AND o.session=$2 ON CONFLICT DO NOTHING").bind(p).bind(s).execute(&mut **tx).await?;
    sqlx::query("INSERT INTO asb_gc_objects SELECT 'sources/'||project||'/'||id FROM asb_sources WHERE project=$1 AND session=$2 ON CONFLICT DO NOTHING").bind(p).bind(s).execute(&mut **tx).await?;
    sqlx::query("UPDATE asb_env e SET release_info=release_info||jsonb_build_object('affected_operations',coalesce((SELECT jsonb_agg(v) FROM jsonb_array_elements_text(release_info->'affected_operations')v WHERE NOT EXISTS(SELECT 1 FROM asb_ops o WHERE o.id=v AND o.project=$1 AND o.session=$2)),'[]'::jsonb),'cancelled_queue',coalesce((SELECT jsonb_agg(v) FROM jsonb_array_elements_text(release_info->'cancelled_queue')v WHERE NOT EXISTS(SELECT 1 FROM asb_ops o WHERE o.id=v AND o.project=$1 AND o.session=$2)),'[]'::jsonb)) WHERE e.project=$1 AND release_request IS NOT NULL AND EXISTS(SELECT 1 FROM asb_ops o WHERE o.env=e.id AND o.session=$2)").bind(p).bind(s).execute(&mut **tx).await?;
    sqlx::query("UPDATE asb_ops a SET concurrent_ops=coalesce((SELECT jsonb_agg(v) FROM jsonb_array_elements_text(a.concurrent_ops)v WHERE NOT EXISTS(SELECT 1 FROM asb_ops o WHERE o.project=$1 AND o.session=$2 AND (o.native=v OR o.id=v))),'[]'::jsonb) WHERE a.project=$1 AND a.session<>$2 AND jsonb_array_length(a.concurrent_ops)>0").bind(p).bind(s).execute(&mut **tx).await?;
    for sql in [
        "DELETE FROM asb_ops WHERE project=$1 AND session=$2",
        "DELETE FROM asb_sources WHERE project=$1 AND session=$2",
        "DELETE FROM asb_rejections WHERE project=$1 AND session=$2",
        "DELETE FROM asb_sessions WHERE project=$1 AND id=$2",
    ] {
        sqlx::query(sql).bind(p).bind(s).execute(&mut **tx).await?;
    }
    sqlx::query("UPDATE asb_env e SET history_hidden=true,key='expired/'||id,signature='',name=id,spec=spec-'metadata'-'workspace_source',release_info='{}' WHERE e.id=ANY($1) AND e.state='terminated' AND NOT EXISTS(SELECT 1 FROM asb_ops o WHERE o.env=e.id) AND NOT EXISTS(SELECT 1 FROM asb_data_access d WHERE d.env=e.id)").bind(environments).execute(&mut **tx).await?;
    Ok(())
}

async fn session_lock(tx: &mut Tx<'_>, p: &str, s: &str) -> Api<()> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1,731504))")
        .bind(format!("{p}/{s}"))
        .execute(&mut **tx)
        .await?;
    Ok(())
}
