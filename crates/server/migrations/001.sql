CREATE TABLE IF NOT EXISTS asb_managers (
 id text PRIMARY KEY, name text NOT NULL, kind text NOT NULL, fingerprint text UNIQUE NOT NULL,
 revision bigint NOT NULL DEFAULT 1, enabled boolean NOT NULL DEFAULT true, config jsonb NOT NULL DEFAULT '{}',
 heartbeat timestamptz, report jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS asb_projects (
 id text PRIMARY KEY, name text NOT NULL, enabled boolean NOT NULL DEFAULT true, config jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS asb_tokens (
 digest text PRIMARY KEY, project text NOT NULL REFERENCES asb_projects, id text NOT NULL UNIQUE, enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS asb_sessions (
 project text NOT NULL REFERENCES asb_projects, id text NOT NULL, labels jsonb NOT NULL DEFAULT '[]',
 touched timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(project,id)
);
CREATE TABLE IF NOT EXISTS asb_env (
 id text PRIMARY KEY, project text NOT NULL REFERENCES asb_projects, manager text NOT NULL REFERENCES asb_managers,
 revision bigint NOT NULL, spec jsonb NOT NULL, name text NOT NULL, key text NOT NULL, signature text NOT NULL,
 native text, node text, state text NOT NULL, one_shot boolean NOT NULL DEFAULT false,
 created timestamptz NOT NULL DEFAULT now(), expires timestamptz NOT NULL,
 released timestamptz, release_request timestamptz, release_info jsonb NOT NULL DEFAULT '{}',
 UNIQUE(project,key)
);
CREATE TABLE IF NOT EXISTS asb_ops (
 id text PRIMARY KEY, attempt text UNIQUE NOT NULL, project text NOT NULL, session text NOT NULL,
 env text NOT NULL REFERENCES asb_env, key text NOT NULL, signature text NOT NULL, request jsonb NOT NULL,
 labels jsonb NOT NULL, trace jsonb NOT NULL, state text NOT NULL, cancel text NOT NULL DEFAULT 'none',
 created timestamptz NOT NULL DEFAULT now(), deadline timestamptz NOT NULL, started timestamptz, ended timestamptz,
 native text, result jsonb, terminal_at timestamptz, stop_reason text, background boolean NOT NULL,
 required_evidence jsonb NOT NULL, UNIQUE(project,key), FOREIGN KEY(project,session) REFERENCES asb_sessions
);
CREATE INDEX IF NOT EXISTS asb_op_env ON asb_ops(env,state,created,id);
CREATE INDEX IF NOT EXISTS asb_op_session ON asb_ops(project,session,created);
CREATE TABLE IF NOT EXISTS asb_tasks (
 id text PRIMARY KEY, env text NOT NULL REFERENCES asb_env, op text REFERENCES asb_ops ON DELETE CASCADE,
 manager text NOT NULL REFERENCES asb_managers, kind text NOT NULL, payload jsonb NOT NULL DEFAULT '{}',
 generation bigint NOT NULL DEFAULT 0, due timestamptz NOT NULL DEFAULT now(), leased_until timestamptz,
 done boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS asb_due ON asb_tasks(manager,due) WHERE NOT done;
CREATE TABLE IF NOT EXISTS asb_files (
 id text PRIMARY KEY, op text NOT NULL REFERENCES asb_ops ON DELETE CASCADE, path text NOT NULL, required boolean NOT NULL,
 state text NOT NULL DEFAULT 'pending', size bigint, sha text, reason text, staged timestamptz, ready timestamptz,
 UNIQUE(op,path)
);
CREATE TABLE IF NOT EXISTS asb_outbox (
 op text NOT NULL REFERENCES asb_ops ON DELETE CASCADE, source text NOT NULL, seq bigint NOT NULL,
 body jsonb NOT NULL, conflict boolean NOT NULL DEFAULT false, indexed boolean NOT NULL DEFAULT false,
 PRIMARY KEY(op,source,seq)
);
CREATE TABLE IF NOT EXISTS asb_events (
 op text NOT NULL REFERENCES asb_ops ON DELETE CASCADE, source text NOT NULL, seq bigint NOT NULL, body jsonb NOT NULL,
 PRIMARY KEY(op,source,seq)
);
CREATE TABLE IF NOT EXISTS asb_shells (
 id text PRIMARY KEY, env text NOT NULL REFERENCES asb_env, cwd text NOT NULL, state text NOT NULL, created timestamptz NOT NULL DEFAULT now(), closed timestamptz
);
CREATE TABLE IF NOT EXISTS asb_templates (
 id text PRIMARY KEY, project text NOT NULL REFERENCES asb_projects, name text NOT NULL, version integer NOT NULL,
 kind text NOT NULL, spec jsonb NOT NULL, created timestamptz NOT NULL DEFAULT now(), UNIQUE(project,name,version)
);
CREATE TABLE IF NOT EXISTS asb_sources (
 id text PRIMARY KEY, project text NOT NULL REFERENCES asb_projects, session text NOT NULL, manifest jsonb NOT NULL,
 created timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS asb_gc_objects (key text PRIMARY KEY);
CREATE TABLE IF NOT EXISTS asb_rejections (id text PRIMARY KEY,project text NOT NULL,session text NOT NULL,step_key text NOT NULL,reason text NOT NULL,created timestamptz NOT NULL DEFAULT now());
ALTER TABLE asb_ops ADD COLUMN IF NOT EXISTS credential_digest text;
ALTER TABLE asb_ops ADD COLUMN IF NOT EXISTS capture_gaps jsonb NOT NULL DEFAULT '[]';
ALTER TABLE asb_ops ADD COLUMN IF NOT EXISTS sandbox_metadata jsonb NOT NULL DEFAULT '{}';
ALTER TABLE asb_ops ADD COLUMN IF NOT EXISTS concurrent_ops jsonb NOT NULL DEFAULT '[]';
CREATE TABLE IF NOT EXISTS asb_streams(op text REFERENCES asb_ops ON DELETE CASCADE,source text NOT NULL,tail bigint,PRIMARY KEY(op,source));
CREATE TABLE IF NOT EXISTS asb_log_chunks(op text REFERENCES asb_ops ON DELETE CASCADE,offset_bytes bigint NOT NULL,data bytea NOT NULL,PRIMARY KEY(op,offset_bytes));
CREATE OR REPLACE VIEW asb_visible_ops AS SELECT o.* FROM asb_ops o JOIN asb_sessions s ON (o.project,o.session)=(s.project,s.id) WHERE s.touched+interval '7 days'>now() OR EXISTS (SELECT 1 FROM asb_ops active WHERE (active.project,active.session)=(o.project,o.session) AND active.state IN ('provisioning','running','waiting','unknown'));

CREATE TABLE IF NOT EXISTS asb_materials(op text NOT NULL REFERENCES asb_ops ON DELETE CASCADE,sha text NOT NULL,body bytea,verified boolean NOT NULL DEFAULT false,PRIMARY KEY(op,sha));
CREATE TABLE IF NOT EXISTS asb_node_samples(manager text NOT NULL,node text NOT NULL,sampled_at timestamptz NOT NULL,scope text NOT NULL,metrics jsonb NOT NULL,PRIMARY KEY(manager,node,sampled_at));

CREATE TABLE IF NOT EXISTS asb_receipts(op text REFERENCES asb_ops ON DELETE CASCADE,id text NOT NULL,digest text NOT NULL,body jsonb NOT NULL,PRIMARY KEY(op,id));

ALTER TABLE asb_streams ADD COLUMN IF NOT EXISTS conflict boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS asb_event_identity ON asb_outbox(op,(body->>'event_id')) WHERE body ? 'event_id';

ALTER TABLE asb_rejections ADD COLUMN IF NOT EXISTS intent text NOT NULL DEFAULT 'dispatch', ADD COLUMN IF NOT EXISTS operation_name text NOT NULL DEFAULT 'submit', ADD COLUMN IF NOT EXISTS labels jsonb NOT NULL DEFAULT '[]';

ALTER TABLE asb_env ADD COLUMN IF NOT EXISTS history_hidden boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS asb_instance_samples(env text REFERENCES asb_env ON DELETE CASCADE,sampled_at timestamptz NOT NULL,metrics jsonb NOT NULL,PRIMARY KEY(env,sampled_at));
