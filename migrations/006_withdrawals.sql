-- Informes retirados por un reclamo. Valen para todas las identidades con el mismo nombre.
CREATE TABLE IF NOT EXISTS withdrawals (name_key text PRIMARY KEY, created_at timestamptz NOT NULL);
INSERT INTO schema_migrations(version) VALUES ('006_withdrawals') ON CONFLICT DO NOTHING;
