-- Applied transactionally under an advisory lock. Public evidence and private sessions are separate.
CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS people (
  id text PRIMARY KEY CHECK (id ~ '^[a-f0-9]{64}$'),
  identity jsonb NOT NULL, created_at timestamptz NOT NULL, version bigint NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS section_versions (
  person_id text NOT NULL REFERENCES people(id),
  section text NOT NULL CHECK (section IN ('profile','assets','legal','transparency','interests','funding','decisions')),
  revision uuid PRIMARY KEY, sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE, updated_at timestamptz NOT NULL, snapshot jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS section_latest ON section_versions(person_id, section, updated_at, revision);
CREATE TABLE IF NOT EXISTS saved_people (
  owner_id uuid NOT NULL, person_id text NOT NULL REFERENCES people(id), PRIMARY KEY(owner_id, person_id)
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY, owner_id uuid NOT NULL, expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expiration ON sessions(expires_at);
CREATE TABLE IF NOT EXISTS questions (
  person_id text NOT NULL REFERENCES people(id), owner_id uuid NOT NULL,
  question_key text NOT NULL, question text NOT NULL,
  PRIMARY KEY(person_id, owner_id, question_key)
);
CREATE TABLE IF NOT EXISTS question_versions (
  person_id text NOT NULL, owner_id uuid NOT NULL, question_key text NOT NULL,
  revision uuid PRIMARY KEY, sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE, updated_at timestamptz NOT NULL, snapshot jsonb NOT NULL,
  FOREIGN KEY(person_id, owner_id, question_key) REFERENCES questions(person_id, owner_id, question_key)
);
CREATE INDEX IF NOT EXISTS question_latest ON question_versions(person_id, owner_id, question_key, updated_at, revision);
CREATE TABLE IF NOT EXISTS section_errors (
  person_id text NOT NULL REFERENCES people(id), section text NOT NULL,
  error jsonb NOT NULL, PRIMARY KEY(person_id, section)
);
CREATE TABLE IF NOT EXISTS question_errors (
  person_id text NOT NULL, owner_id uuid NOT NULL, question_key text NOT NULL, error jsonb NOT NULL,
  PRIMARY KEY(person_id, owner_id, question_key),
  FOREIGN KEY(person_id, owner_id, question_key) REFERENCES questions(person_id, owner_id, question_key)
);
CREATE TABLE IF NOT EXISTS provider_calls (
  id bigserial PRIMARY KEY, owner_id uuid NOT NULL, started_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS provider_calls_time ON provider_calls(started_at);
CREATE INDEX IF NOT EXISTS provider_calls_owner_time ON provider_calls(owner_id, started_at);
CREATE TABLE IF NOT EXISTS provider_leases (
  id uuid PRIMARY KEY, expires_at timestamptz NOT NULL
);
INSERT INTO schema_migrations(version) VALUES ('001_initial') ON CONFLICT DO NOTHING;
