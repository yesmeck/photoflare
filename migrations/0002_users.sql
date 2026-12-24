CREATE TABLE users (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  is_admin   INTEGER NOT NULL DEFAULT 0,
  status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'blocked', 'deleted')),
  created_at INTEGER NOT NULL
);
-- The admin exists from the start and owns everything uploaded before there were users.
-- `npm run admin-link` creates the link that gives this account its first passkey.
INSERT INTO users (id, name, is_admin, created_at) VALUES ('owner', 'Owner', 1, unixepoch() * 1000);

CREATE TABLE passkeys (
  id           TEXT PRIMARY KEY,           -- WebAuthn credential id, base64url
  user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  public_key   BLOB NOT NULL,
  counter      INTEGER NOT NULL,
  transports   TEXT NOT NULL,              -- JSON array
  label        TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX passkeys_user ON passkeys (user_id);

-- Session and invite tokens are stored only as SHA-256 hashes.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  passkey_id TEXT NOT NULL REFERENCES passkeys (id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE INDEX sessions_passkey ON sessions (passkey_id);

CREATE TABLE invites (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT REFERENCES users (id) ON DELETE CASCADE, -- set: adds a passkey to this account; null: creates one
  name       TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- One-time WebAuthn challenges, deleted when used.
CREATE TABLE challenges (
  id          TEXT PRIMARY KEY,
  challenge   TEXT NOT NULL,
  user_id     TEXT,                        -- null while signing in
  invite_hash TEXT,
  name        TEXT,
  expires_at  INTEGER NOT NULL
);

-- photos.hash must become unique per user, which means rebuilding the table. Dropping `photos` while other tables
-- still reference it would cascade and erase their rows, so the children are copied and dropped before their parents.
CREATE TABLE photos_new (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users (id),
  hash        TEXT NOT NULL,              -- SHA-256 of the file (or a "p:" fingerprint for very large files)
  status      TEXT NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'ready')),
  kind        TEXT NOT NULL CHECK (kind IN ('image', 'video')),
  filename    TEXT NOT NULL,
  mime        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  width       INTEGER NOT NULL,
  height      INTEGER NOT NULL,
  duration    REAL,
  taken_at    TEXT NOT NULL,              -- camera wall-clock time, YYYY-MM-DDTHH:MM:SS, no zone
  created_at  INTEGER NOT NULL,           -- unix ms
  lat         REAL,
  lon         REAL,
  camera      TEXT,
  lens        TEXT,
  exposure    TEXT,                       -- display string, e.g. "1/250 s · f/1.8 · ISO 100"
  description TEXT NOT NULL DEFAULT '',
  favorite    INTEGER NOT NULL DEFAULT 0,
  deleted_at  INTEGER,                    -- unix ms; set while in the trash
  UNIQUE (user_id, hash)
);
INSERT INTO photos_new (id, user_id, hash, status, kind, filename, mime, size, width, height, duration, taken_at,
    created_at, lat, lon, camera, lens, exposure, description, favorite, deleted_at)
  SELECT id, 'owner', hash, status, kind, filename, mime, size, width, height, duration, taken_at,
    created_at, lat, lon, camera, lens, exposure, description, favorite, deleted_at FROM photos;

CREATE TABLE albums_new (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users (id),
  title       TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  share_token TEXT UNIQUE
);
INSERT INTO albums_new (id, user_id, title, created_at, share_token)
  SELECT id, 'owner', title, created_at, share_token FROM albums;

CREATE TABLE photo_tags_new (
  photo_id TEXT NOT NULL REFERENCES photos_new (id) ON DELETE CASCADE,
  tag      TEXT NOT NULL,
  PRIMARY KEY (photo_id, tag)
) WITHOUT ROWID;
INSERT INTO photo_tags_new (photo_id, tag) SELECT photo_id, tag FROM photo_tags;

CREATE TABLE album_photos_new (
  album_id TEXT NOT NULL REFERENCES albums_new (id) ON DELETE CASCADE,
  photo_id TEXT NOT NULL REFERENCES photos_new (id) ON DELETE CASCADE,
  PRIMARY KEY (album_id, photo_id)
) WITHOUT ROWID;
INSERT INTO album_photos_new (album_id, photo_id) SELECT album_id, photo_id FROM album_photos;

DROP TABLE photo_tags;
DROP TABLE album_photos;
DROP TABLE photos;
DROP TABLE albums;
-- Renaming also updates the foreign keys that point at the renamed table.
ALTER TABLE photos_new RENAME TO photos;
ALTER TABLE albums_new RENAME TO albums;
ALTER TABLE photo_tags_new RENAME TO photo_tags;
ALTER TABLE album_photos_new RENAME TO album_photos;

CREATE INDEX photos_timeline ON photos (user_id, status, taken_at DESC, id DESC);
CREATE INDEX photos_deleted ON photos (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX photo_tags_tag ON photo_tags (tag);
CREATE INDEX albums_user ON albums (user_id);
CREATE INDEX album_photos_photo ON album_photos (photo_id);
