ALTER TABLE asb_env ADD COLUMN create_session text;
ALTER TABLE asb_env ADD COLUMN create_trace jsonb;
CREATE INDEX asb_environment_session ON asb_env(project,create_session) WHERE create_session IS NOT NULL;
CREATE OR REPLACE FUNCTION asb_session_active(session_project text,session_name text)
RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM asb_ops o WHERE o.project=session_project AND o.session=session_name AND o.state IN('provisioning','running','waiting','unknown'))
 OR EXISTS(SELECT 1 FROM asb_tasks t JOIN asb_env e ON e.id=t.env WHERE e.project=session_project AND t.payload->>'session_id'=session_name AND NOT t.done AND t.kind IN('snapshot','pause','resume'))
 OR EXISTS(SELECT 1 FROM asb_data_access d WHERE d.project=session_project AND d.session=session_name AND d.ended IS NULL AND d.heartbeat>now()-interval '30 seconds')
 OR EXISTS(SELECT 1 FROM asb_env e WHERE e.project=session_project AND e.create_session=session_name AND e.state IN('provisioning','draining') AND e.spec ? 'initialization')
$$;
