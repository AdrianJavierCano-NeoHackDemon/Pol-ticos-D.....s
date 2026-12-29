-- Turnos con vencimiento en lugar de conexiones retenidas: esperar a la IA no ocupa la base.
CREATE TABLE IF NOT EXISTS work_locks (key text PRIMARY KEY, token uuid NOT NULL, expires_at timestamptz NOT NULL);
ALTER TABLE provider_leases ADD COLUMN IF NOT EXISTS owner_id uuid;
INSERT INTO schema_migrations(version) VALUES ('005_coordination') ON CONFLICT DO NOTHING;
