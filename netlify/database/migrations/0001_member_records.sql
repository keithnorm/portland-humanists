-- One row per member, video, set of minutes and so on (see src/lib/database.ts).
-- "json" rather than "jsonb" because it keeps fields in the order they were saved.
CREATE TABLE IF NOT EXISTS records (
  kind text NOT NULL,
  id text NOT NULL,
  data json NOT NULL,
  position bigint GENERATED ALWAYS AS IDENTITY,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, id)
);
CREATE INDEX IF NOT EXISTS records_in_order ON records (kind, position);
