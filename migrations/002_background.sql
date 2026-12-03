-- Cola duradera de actualizaciones en segundo plano e índice para paginar el historial por secuencia.
CREATE TABLE IF NOT EXISTS research_jobs (
  id uuid PRIMARY KEY,
  person_id text NOT NULL REFERENCES people(id),
  section text NOT NULL CHECK (section IN ('profile','assets','legal','transparency','interests','funding','decisions')),
  status text NOT NULL CHECK (status IN ('pending','running','done','failed')),
  attempts integer NOT NULL DEFAULT 0,
  run_at timestamptz NOT NULL,
  lease_expires_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
-- Una sola tarea activa por identidad y sección: encolar dos veces es inofensivo.
CREATE UNIQUE INDEX IF NOT EXISTS research_jobs_active ON research_jobs(person_id, section) WHERE status IN ('pending','running');
CREATE INDEX IF NOT EXISTS research_jobs_due ON research_jobs(status, run_at);
CREATE INDEX IF NOT EXISTS research_jobs_finished ON research_jobs(updated_at) WHERE status IN ('done','failed');
CREATE INDEX IF NOT EXISTS section_versions_sequence ON section_versions(person_id, section, sequence DESC);
CREATE INDEX IF NOT EXISTS saved_people_person ON saved_people(person_id);
CREATE INDEX IF NOT EXISTS question_versions_owner ON question_versions(owner_id);
INSERT INTO schema_migrations(version) VALUES ('002_background') ON CONFLICT DO NOTHING;
