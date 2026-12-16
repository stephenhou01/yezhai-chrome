-- Historical copies are separate from the mutable sync tables.
CREATE TABLE IF NOT EXISTS yz_note_backup (
  owner uuid NOT NULL REFERENCES neon_auth."user"(id) ON DELETE CASCADE,
  id uuid NOT NULL, stamp text COLLATE "C" NOT NULL,
  days date[] NOT NULL, last_day date NOT NULL, body jsonb NOT NULL,
  PRIMARY KEY(owner,id,stamp)
);
CREATE TABLE IF NOT EXISTS yz_manual_backup (
  owner uuid NOT NULL REFERENCES neon_auth."user"(id) ON DELETE CASCADE,
  backup uuid NOT NULL, part integer NOT NULL, parts integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  clips jsonb NOT NULL, notes jsonb NOT NULL,
  PRIMARY KEY(owner,backup,part),
  CHECK (parts BETWEEN 1 AND 64 AND part>=0 AND part<parts),
  CHECK (jsonb_typeof(clips)='array' AND jsonb_typeof(notes)='array')
);
REVOKE ALL ON yz_note_backup,yz_manual_backup FROM PUBLIC;
