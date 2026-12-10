CREATE TABLE asb_data_tickets(
 digest text PRIMARY KEY,project text NOT NULL REFERENCES asb_projects,
 env text NOT NULL REFERENCES asb_env ON DELETE CASCADE,manager text NOT NULL,
 revision bigint NOT NULL,native text NOT NULL,session text NOT NULL,
 kind text NOT NULL,port integer,terminal text,cursor bigint NOT NULL DEFAULT 0,
 read_only boolean NOT NULL DEFAULT false,trace jsonb NOT NULL,labels jsonb,expires timestamptz NOT NULL,
 created timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX asb_ticket_env ON asb_data_tickets(env,expires);
CREATE TABLE asb_data_access(
 id text PRIMARY KEY,project text NOT NULL,session text NOT NULL,env text NOT NULL REFERENCES asb_env ON DELETE CASCADE,
 kind text NOT NULL,path text,port integer,terminal text,status integer,reason text,
 started timestamptz NOT NULL DEFAULT now(),heartbeat timestamptz NOT NULL DEFAULT now(),
 ended timestamptz,bytes_in bigint NOT NULL DEFAULT 0,bytes_out bigint NOT NULL DEFAULT 0,
 trace jsonb NOT NULL,FOREIGN KEY(project,session) REFERENCES asb_sessions(project,id) ON DELETE CASCADE
);
CREATE INDEX asb_data_session ON asb_data_access(project,session,started);

CREATE OR REPLACE FUNCTION asb_session_active(session_project text,session_name text)
RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM asb_ops o WHERE o.project=session_project AND o.session=session_name AND o.state IN('provisioning','running','waiting','unknown'))
 OR EXISTS(SELECT 1 FROM asb_tasks t JOIN asb_env e ON e.id=t.env WHERE e.project=session_project AND t.payload->>'session_id'=session_name AND NOT t.done AND t.kind IN('snapshot','pause','resume'))
 OR EXISTS(SELECT 1 FROM asb_data_access d WHERE d.project=session_project AND d.session=session_name AND d.ended IS NULL AND d.heartbeat>now()-interval '30 seconds')
$$;

ALTER TABLE asb_env ADD COLUMN initialization jsonb NOT NULL DEFAULT '{"state":"not_required","steps":[]}';

CREATE TABLE asb_volumes(
 id text PRIMARY KEY,project text NOT NULL REFERENCES asb_projects,manager text NOT NULL REFERENCES asb_managers,
 revision bigint NOT NULL,name text NOT NULL,capacity_gib float8 NOT NULL,kind text NOT NULL,
 state text NOT NULL DEFAULT 'creating',native text,native_uid text,key text NOT NULL,signature text NOT NULL,
 generation bigint NOT NULL DEFAULT 0,leased_until timestamptz,due timestamptz NOT NULL DEFAULT now(),
 last_error jsonb,created timestamptz NOT NULL DEFAULT now(),UNIQUE(project,key)
);
CREATE TABLE asb_volume_mounts(volume text NOT NULL REFERENCES asb_volumes,env text PRIMARY KEY REFERENCES asb_env ON DELETE CASCADE,read_only boolean NOT NULL);

CREATE TABLE asb_warm_configs(id text PRIMARY KEY,project text NOT NULL REFERENCES asb_projects,
 name text NOT NULL,template_id text NOT NULL REFERENCES asb_templates,manager text NOT NULL REFERENCES asb_managers,
 desired bigint NOT NULL,ttl_minutes bigint NOT NULL,last_error jsonb,created timestamptz NOT NULL DEFAULT now());
ALTER TABLE asb_env ADD COLUMN warm_config text REFERENCES asb_warm_configs;
ALTER TABLE asb_env ADD COLUMN warm_claimed boolean NOT NULL DEFAULT true;
ALTER TABLE asb_env ADD COLUMN warm_signature text NOT NULL DEFAULT '';
ALTER TABLE asb_env ADD COLUMN claimed_at timestamptz;
CREATE INDEX asb_warm_ready ON asb_env(warm_config,warm_signature,state)WHERE NOT warm_claimed;
CREATE TABLE asb_warm_leases(project text NOT NULL REFERENCES asb_projects,key text NOT NULL,signature text NOT NULL,env text NOT NULL REFERENCES asb_env,PRIMARY KEY(project,key));
