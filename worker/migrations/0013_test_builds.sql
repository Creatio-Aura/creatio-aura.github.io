-- Test builds (Andrew, 2026-12-29): every version's links for each way in, kept as history, and personal links
-- ("invites") he makes in the creator for anyone he picks, which open a page at /try/<code> that shows them
-- how to get that build (src/builds.ts, src/try.ts). The builds table (0007) still holds the newest link per
-- platform for the "You're in" emails: setting the newest version's links here updates it too.

CREATE TABLE build_versions (
  project TEXT NOT NULL,               -- "ignis"
  version TEXT NOT NULL,               -- e.g. "1.0.5"
  platform TEXT NOT NULL,              -- ios, android-play, android-file, web
  url TEXT NOT NULL DEFAULT '',        -- TestFlight link, Play test link, the app file, the web game ("" for the usual one)
  status TEXT NOT NULL,                -- building, waiting-review, ready, live
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project, version, platform)
);

CREATE TABLE invites (
  code TEXT PRIMARY KEY,               -- e.g. "K7Q-4MD": six letters and digits, none that look alike
  project TEXT NOT NULL,
  name TEXT NOT NULL,                  -- who it's for, as Andrew wrote it
  email TEXT,                          -- lower case; needed for iPhone, Google Play and the web
  platforms TEXT NOT NULL,             -- JSON, e.g. ["ios","web"]
  version TEXT,                        -- null: always the newest
  expires_at TEXT,                     -- null: no end
  created_at TEXT NOT NULL,
  opened_at TEXT,                      -- first opened (link previews don't count)
  last_seen_at TEXT,
  opens INTEGER NOT NULL DEFAULT 0,
  downloaded_at TEXT,                  -- first downloaded the Android app file
  downloads INTEGER NOT NULL DEFAULT 0,
  testflight_at TEXT,                  -- first opened the TestFlight invite
  play_at TEXT,                        -- first opened the Google Play test
  web_link_at TEXT,                    -- last asked for the web game's sign-in email
  signed_in_at TEXT,                   -- first signed in to the web game (the web game says)
  plays INTEGER NOT NULL DEFAULT 0,    -- days they opened the web game
  emailed_at TEXT,                     -- Andrew emailed them the link
  signup_id INTEGER,                   -- the tester row this link made for the web game: removed when it's turned off
  revoked_at TEXT                      -- turned off
);
CREATE INDEX invites_by_project ON invites (project, created_at);
CREATE INDEX invites_by_email ON invites (email);
