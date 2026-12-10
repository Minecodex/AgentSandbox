ALTER TABLE asb_tasks ADD COLUMN IF NOT EXISTS created timestamptz NOT NULL DEFAULT now(),
 ADD COLUMN IF NOT EXISTS completed_at timestamptz,
 ADD COLUMN IF NOT EXISTS result jsonb;
CREATE INDEX IF NOT EXISTS asb_task_env_history ON asb_tasks(env,kind,created);
ALTER TABLE asb_tasks ADD COLUMN IF NOT EXISTS first_claimed_at timestamptz;
ALTER TABLE asb_env ADD COLUMN IF NOT EXISTS object_confirmed_at timestamptz,
 ADD COLUMN IF NOT EXISTS ready_confirmed_at timestamptz;
ALTER TABLE asb_outbox ADD COLUMN IF NOT EXISTS indexed_at timestamptz;
ALTER TABLE asb_materials ADD COLUMN IF NOT EXISTS verified_at timestamptz;
CREATE TABLE IF NOT EXISTS asb_observation_projection(
 op text PRIMARY KEY REFERENCES asb_ops(id) ON DELETE CASCADE,
 delivery_state text NOT NULL,
 coverage_state text NOT NULL DEFAULT 'full',
 checked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS asb_projection_pending ON asb_observation_projection(delivery_state,checked_at);
