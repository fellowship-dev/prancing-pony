CREATE TABLE tables (
  worker TEXT PRIMARY KEY,
  address TEXT NOT NULL,
  inn TEXT NOT NULL,
  owner_token TEXT NOT NULL,
  files TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL,
  filled_at TEXT NOT NULL,
  slug TEXT UNIQUE,
  old_slug TEXT,
  name TEXT,
  tint TEXT,
  keeper TEXT,
  email TEXT,
  email_hash TEXT UNIQUE,
  route_id TEXT,
  claimed_at TEXT,
  paused_at TEXT,
  paused_letter_at TEXT,
  kept_at TEXT,
  deleted_at TEXT,
  freed_at TEXT,
  fault TEXT
);

CREATE TABLE codes (
  email_hash TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE knocks (
  kind TEXT NOT NULL,
  who TEXT NOT NULL,
  at INTEGER NOT NULL
);

CREATE INDEX knocks_by_who ON knocks (kind, who, at);

CREATE TABLE queue (
  email_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  tint TEXT NOT NULL,
  keeper TEXT NOT NULL,
  asked_at TEXT NOT NULL
);
