-- Cuentas con Google. Sin contraseñas: el dueño se deriva del identificador estable de Google.
CREATE TABLE IF NOT EXISTS accounts (
  owner_id uuid PRIMARY KEY, email text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), last_login_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sessions_owner ON sessions(owner_id);
INSERT INTO schema_migrations(version) VALUES ('003_accounts') ON CONFLICT DO NOTHING;
