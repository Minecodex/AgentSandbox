ALTER TABLE asb_warm_configs ADD COLUMN checked_at timestamptz;
CREATE INDEX asb_warm_rotation ON asb_warm_configs(checked_at ASC NULLS FIRST,created);
ALTER TABLE asb_data_tickets ADD COLUMN call_labels jsonb NOT NULL DEFAULT '[]';
ALTER TABLE asb_data_access ADD COLUMN labels jsonb NOT NULL DEFAULT '[]';
ALTER TABLE asb_data_access ADD COLUMN session_labels jsonb NOT NULL DEFAULT '[]';

ALTER TABLE asb_data_tickets ADD COLUMN sdk text;
ALTER TABLE asb_data_access ADD COLUMN sdk text;
