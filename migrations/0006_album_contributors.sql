-- Albums several people can add to. A photo in an album still belongs to whoever uploaded it, so `photos.user_id`
-- says who added it, and only its owner's library counts and can delete it.
CREATE TABLE album_members (
  album_id TEXT NOT NULL REFERENCES albums (id) ON DELETE CASCADE,
  user_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (album_id, user_id)
) WITHOUT ROWID;
CREATE INDEX album_members_user ON album_members (user_id);

-- One-time links that make whoever opens them, signed in, a contributor. Stored only as SHA-256 hashes.
CREATE TABLE album_invites (
  token_hash TEXT PRIMARY KEY,
  album_id   TEXT NOT NULL REFERENCES albums (id) ON DELETE CASCADE,
  name       TEXT NOT NULL,                -- who the owner made it for, to tell pending links apart
  expires_at INTEGER NOT NULL
);
CREATE INDEX album_invites_album ON album_invites (album_id);
