-- Phone, tablet and desktop apps. They can't use the site's passkeys, so a signed-in browser vouches for them once.
CREATE TABLE devices (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,       -- signs API requests
  media_hash   TEXT NOT NULL UNIQUE,       -- travels in image URLs, so it can only read files
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL
);
CREATE INDEX devices_user ON devices (user_id);

-- One-time codes handed from the browser to the app, useless without the secret the app kept.
CREATE TABLE device_codes (
  code_hash  TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  challenge  TEXT NOT NULL,                -- SHA-256 of that secret
  name       TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
