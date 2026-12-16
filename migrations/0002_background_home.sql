-- One opt-in per signed-in workspace. The user FK covers both native users
-- and the original owner linked to a Cloudflare Access subject.
CREATE TABLE background_home (
  owner TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
  settings TEXT NOT NULL CHECK(json_valid(settings)),
  revision TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
  last_active INTEGER NOT NULL,
  due_at INTEGER NOT NULL,
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  issue TEXT,
  snapshot TEXT,
  expires_at INTEGER,
  articles TEXT NOT NULL DEFAULT '[]',
  purge_articles INTEGER,
  research_index INTEGER NOT NULL DEFAULT 0,
  feedback TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX background_due ON background_home(enabled, due_at);
CREATE INDEX background_inactive ON background_home(last_active);
CREATE INDEX background_expiry ON background_home(expires_at) WHERE expires_at IS NOT NULL;
CREATE INDEX background_articles ON background_home(purge_articles) WHERE purge_articles IS NOT NULL;

-- A short-lived usage limit survives changing, removing or recreating
-- a plan. No user ID, source, topic, settings or content is retained.
CREATE TABLE home_research_claim (
  digest TEXT PRIMARY KEY NOT NULL,
  local_day TEXT NOT NULL,
  attempted_at INTEGER NOT NULL
);
CREATE INDEX research_expiry ON home_research_claim(attempted_at);
