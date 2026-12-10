CREATE INDEX IF NOT EXISTS asb_lifecycle_session ON asb_tasks((payload->>'session_id'),env)
 WHERE NOT done AND kind IN('snapshot','pause','resume');
CREATE INDEX IF NOT EXISTS asb_active_session_ops ON asb_ops(project,session)
 WHERE state IN('provisioning','running','waiting','unknown');
CREATE OR REPLACE FUNCTION asb_session_active(session_project text,session_name text)
RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM asb_ops o WHERE o.project=session_project AND o.session=session_name
  AND o.state IN('provisioning','running','waiting','unknown'))
 OR EXISTS(SELECT 1 FROM asb_tasks t JOIN asb_env e ON e.id=t.env WHERE e.project=session_project
  AND t.payload->>'session_id'=session_name AND NOT t.done AND t.kind IN('snapshot','pause','resume'))
$$;
CREATE OR REPLACE VIEW asb_visible_ops AS
 SELECT o.* FROM asb_ops o JOIN asb_sessions s ON(o.project,o.session)=(s.project,s.id)
 WHERE s.touched+interval '7 days'>now() OR asb_session_active(s.project,s.id);
