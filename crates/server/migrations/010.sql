ALTER TABLE asb_data_access ADD COLUMN method text;
ALTER TABLE asb_env DROP CONSTRAINT asb_env_warm_config_fkey;
ALTER TABLE asb_env ADD CONSTRAINT asb_env_warm_config_fkey FOREIGN KEY(warm_config)REFERENCES asb_warm_configs ON DELETE SET NULL;
