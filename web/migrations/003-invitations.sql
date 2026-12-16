-- Phase 1: a single level of membership. No content or credentials change hands.
CREATE TABLE IF NOT EXISTS yz_pool (
  owner uuid PRIMARY KEY REFERENCES neon_auth."user"(id) ON DELETE CASCADE,
  space_mb integer NOT NULL DEFAULT 1024 CHECK(space_mb BETWEEN 1 AND 1048576)
);
CREATE TABLE IF NOT EXISTS yz_invite (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid NOT NULL REFERENCES yz_pool(owner) ON DELETE CASCADE,
  digest text NOT NULL UNIQUE,
  expires_at timestamptz,
  max_uses integer NOT NULL CHECK(max_uses BETWEEN 1 AND 100),
  used integer NOT NULL DEFAULT 0 CHECK(used BETWEEN 0 AND max_uses),
  revoked boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS yz_invite_owner ON yz_invite(owner);
CREATE TABLE IF NOT EXISTS yz_member (
  member uuid PRIMARY KEY REFERENCES neon_auth."user"(id) ON DELETE CASCADE,
  owner uuid NOT NULL REFERENCES yz_pool(owner) ON DELETE CASCADE CHECK(owner<>member),
  joined_at timestamptz NOT NULL DEFAULT now(),
  paused boolean NOT NULL DEFAULT false,
  daily integer NOT NULL DEFAULT 50 CHECK(daily BETWEEN 0 AND 100000),
  monthly bigint NOT NULL DEFAULT 1000000 CHECK(monthly BETWEEN 0 AND 1000000000),
  output integer NOT NULL DEFAULT 4096 CHECK(output BETWEEN 16 AND 128000),
  space_mb integer NOT NULL DEFAULT 100 CHECK(space_mb BETWEEN 0 AND 1048576),
  model text NOT NULL DEFAULT '',
  version uuid NOT NULL DEFAULT gen_random_uuid()
);
ALTER TABLE yz_invite ADD COLUMN IF NOT EXISTS shares jsonb NOT NULL DEFAULT '{}';
ALTER TABLE yz_member ADD COLUMN IF NOT EXISTS shares jsonb NOT NULL DEFAULT '{}';
ALTER TABLE yz_member ADD COLUMN IF NOT EXISTS binding uuid NOT NULL DEFAULT gen_random_uuid();
CREATE TABLE IF NOT EXISTS yz_mirror (
  member uuid NOT NULL REFERENCES yz_member(member) ON DELETE CASCADE,
  provider text NOT NULL CHECK(provider IN ('baidu','dropbox')),
  notes boolean NOT NULL, binding text NOT NULL, cursor_rev bigint NOT NULL DEFAULT 0,
  busy_until timestamptz, lease uuid,
  PRIMARY KEY(member,provider,notes)
);
REVOKE ALL ON yz_mirror FROM PUBLIC;
CREATE INDEX IF NOT EXISTS yz_members ON yz_member(owner);
-- Keep metering across removal/rejoin within a month. No prompts or responses.
CREATE TABLE IF NOT EXISTS yz_usage (
  owner uuid NOT NULL REFERENCES neon_auth."user"(id) ON DELETE CASCADE,
  member uuid NOT NULL REFERENCES neon_auth."user"(id) ON DELETE CASCADE,
  day date NOT NULL,
  requests integer NOT NULL DEFAULT 0,
  input_tokens bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  reserved bigint NOT NULL DEFAULT 0 CHECK(reserved>=0),
  usd numeric(16,8) NOT NULL DEFAULT 0,
  unpriced integer NOT NULL DEFAULT 0,
  PRIMARY KEY(owner,member,day)
);
CREATE TABLE IF NOT EXISTS yz_login_limit (
  bucket text PRIMARY KEY, attempts integer NOT NULL, until_at timestamptz NOT NULL
);
REVOKE ALL ON yz_pool,yz_invite,yz_member,yz_usage,yz_login_limit FROM PUBLIC;

CREATE OR REPLACE FUNCTION yz_bytes(uid uuid) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT sum(octet_length(body::text)) FROM yz_clip WHERE owner=uid AND NOT deleted),0)
       + coalesce((SELECT sum(octet_length(body::text)) FROM yz_note WHERE owner=uid AND NOT deleted),0)
$$;
-- Called inside the write transaction after the group lock. A quota error rolls
-- back the entire batch, including cursor changes. Pure deletions remain possible.
CREATE OR REPLACE FUNCTION yz_check_space(uid uuid, expected uuid, removing boolean)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE m yz_member%ROWTYPE;
BEGIN
  SELECT * INTO m FROM yz_member WHERE member=uid;
  IF m.version IS DISTINCT FROM expected OR m.paused THEN
    RAISE EXCEPTION USING ERRCODE='YZ403',MESSAGE='membership changed';
  END IF;
  IF expected IS NULL OR removing THEN RETURN; END IF;
  IF yz_bytes(uid)>m.space_mb::bigint*1048576 OR
     (SELECT sum(yz_bytes(member)) FROM yz_member WHERE owner=m.owner)>
     (SELECT space_mb::bigint*1048576 FROM yz_pool WHERE owner=m.owner) THEN
    RAISE EXCEPTION USING ERRCODE='YZ413',MESSAGE='storage quota';
  END IF;
END $$;
REVOKE ALL ON FUNCTION yz_bytes(uuid),yz_check_space(uuid,uuid,boolean) FROM PUBLIC;
