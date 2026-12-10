CREATE TABLE asb_manager_groups (
 id text PRIMARY KEY,
 name text NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 80)
);
ALTER TABLE asb_managers ADD COLUMN group_id text REFERENCES asb_manager_groups;
ALTER TABLE asb_ops ADD COLUMN sdk text;
CREATE OR REPLACE VIEW asb_visible_ops AS
 SELECT o.* FROM asb_ops o JOIN asb_sessions s ON (o.project,o.session)=(s.project,s.id)
 WHERE s.touched+interval '7 days'>now() OR EXISTS (
  SELECT 1 FROM asb_ops active WHERE (active.project,active.session)=(s.project,s.id)
  AND active.state IN ('provisioning','running','waiting','unknown')
 );
