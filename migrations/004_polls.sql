-- Encuestas publicadas (sección nueva del informe), encuestas propias y fechas de elecciones para la veda.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version='004_polls') THEN
    ALTER TABLE section_versions DROP CONSTRAINT IF EXISTS section_versions_section_check;
    ALTER TABLE section_versions ADD CONSTRAINT section_versions_section_check CHECK (section IN ('profile','assets','legal','transparency','interests','funding','decisions','polls'));
    ALTER TABLE research_jobs DROP CONSTRAINT IF EXISTS research_jobs_section_check;
    ALTER TABLE research_jobs ADD CONSTRAINT research_jobs_section_check CHECK (section IN ('profile','assets','legal','transparency','interests','funding','decisions','polls'));
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS elections (id uuid PRIMARY KEY, name text NOT NULL, date text NOT NULL);
CREATE TABLE IF NOT EXISTS polls (
  id uuid PRIMARY KEY, office text NOT NULL, jurisdiction text NOT NULL, created_at timestamptz NOT NULL, closes_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS poll_options (
  id uuid PRIMARY KEY, poll_id uuid NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  position integer NOT NULL, name text NOT NULL, party text, votes integer NOT NULL DEFAULT 0
);
ALTER TABLE poll_options ADD COLUMN IF NOT EXISTS shown integer NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS poll_options_poll ON poll_options(poll_id, position);
-- Solo consta que alguien votó. A propósito no guarda cuenta, opción ni hora: la preferencia política es un dato sensible.
CREATE TABLE IF NOT EXISTS poll_voters (mark text PRIMARY KEY, poll_id uuid NOT NULL REFERENCES polls(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS poll_voters_poll ON poll_voters(poll_id);
INSERT INTO schema_migrations(version) VALUES ('004_polls') ON CONFLICT DO NOTHING;
