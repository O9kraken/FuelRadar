GRANT USAGE ON SCHEMA public TO fuelradar_api;
GRANT SELECT ON cities,stations,station_fuels,sources,evidence,quarantine,audit_log,outbox TO fuelradar_api;
GRANT INSERT ON evidence,audit_log,outbox,quarantine TO fuelradar_api;
GRANT UPDATE(decision) ON evidence TO fuelradar_api;
GRANT UPDATE(enabled,reset_at) ON sources TO fuelradar_api;
GRANT USAGE ON SEQUENCE evidence_id_seq,audit_log_id_seq,outbox_id_seq TO fuelradar_api;
