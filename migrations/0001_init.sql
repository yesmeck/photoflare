CREATE TABLE photos (
  id          TEXT PRIMARY KEY,
  hash        TEXT NOT NULL UNIQUE,       -- SHA-256 of the file (or a "p:" fingerprint for very large files)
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
  deleted_at  INTEGER                     -- unix ms; set while in the trash
);
CREATE INDEX photos_timeline ON photos (status, taken_at DESC, id DESC);
CREATE INDEX photos_deleted ON photos (deleted_at) WHERE deleted_at IS NOT NULL;

CREATE TABLE photo_tags (
  photo_id TEXT NOT NULL REFERENCES photos (id) ON DELETE CASCADE,
  tag      TEXT NOT NULL,
  PRIMARY KEY (photo_id, tag)
) WITHOUT ROWID;
CREATE INDEX photo_tags_tag ON photo_tags (tag);

CREATE TABLE albums (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  share_token TEXT UNIQUE
);

CREATE TABLE album_photos (
  album_id TEXT NOT NULL REFERENCES albums (id) ON DELETE CASCADE,
  photo_id TEXT NOT NULL REFERENCES photos (id) ON DELETE CASCADE,
  PRIMARY KEY (album_id, photo_id)
) WITHOUT ROWID;
CREATE INDEX album_photos_photo ON album_photos (photo_id);
