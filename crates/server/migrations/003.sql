CREATE TABLE asb_console_sessions (
 id_hash text PRIMARY KEY,
 username text NOT NULL,
 credential_id text NOT NULL,
 created timestamptz NOT NULL DEFAULT now(),
 expires timestamptz NOT NULL
);
CREATE INDEX asb_console_session_expiry ON asb_console_sessions(expires);
