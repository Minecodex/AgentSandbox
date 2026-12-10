ALTER TABLE asb_warm_leases DROP CONSTRAINT asb_warm_leases_env_fkey;
ALTER TABLE asb_warm_leases ADD CONSTRAINT asb_warm_leases_env_fkey FOREIGN KEY(env) REFERENCES asb_env ON DELETE CASCADE;
