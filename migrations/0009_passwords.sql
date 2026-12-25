-- An optional password per person, next to their passkeys. The password never gets here: the browser turns it into a
-- key with a slow function, and only a hash of that key is kept. So what is in this table can't be used to sign in.
CREATE TABLE passwords (
  user_id      TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  username     TEXT NOT NULL UNIQUE,       -- lowercase
  kdf          TEXT NOT NULL,              -- the slow function and its cost, so that it can be raised later
  salt         TEXT NOT NULL,
  key_hash     TEXT NOT NULL,              -- SHA-256 of the key
  by_admin     INTEGER NOT NULL DEFAULT 0, -- 1: set through a link that the admin made
  changed_at   INTEGER NOT NULL,
  last_used_at INTEGER
);

-- Like `sessions`, whose rows all belong to a passkey.
CREATE TABLE password_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX password_sessions_user ON password_sessions (user_id);

-- Wrong passwords in a row, and until when the next try has to wait.
CREATE TABLE password_attempts (
  who        TEXT PRIMARY KEY,
  failed     INTEGER NOT NULL,
  wait_until INTEGER NOT NULL,
  last_at    INTEGER NOT NULL
);

ALTER TABLE invites ADD COLUMN by_admin INTEGER NOT NULL DEFAULT 0;

-- One row. Until someone has been able to sign in, the first person to open the site can make the admin's account,
-- for an hour after the database was made. A library that is already in use, or older than that, never opens this way.
CREATE TABLE installation (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  secret     TEXT NOT NULL,                -- random; makes salts and marks browsers that signed in before
  open_until INTEGER NOT NULL,             -- unix ms
  claimed_at INTEGER                       -- set once, by the triggers below, and never cleared
);
INSERT INTO installation (id, secret, open_until, claimed_at)
  SELECT 1, lower(hex(randomblob(32))), coalesce((SELECT created_at FROM users WHERE id = 'owner'), 0) + 3600000,
    CASE WHEN EXISTS (SELECT 1 FROM passkeys) OR EXISTS (SELECT 1 FROM photos) OR EXISTS (SELECT 1 FROM albums)
      OR EXISTS (SELECT 1 FROM users WHERE id <> 'owner' OR name <> 'Owner') THEN unixepoch() * 1000 END;

CREATE TRIGGER installation_claimed_by_passkey AFTER INSERT ON passkeys BEGIN
  UPDATE installation SET claimed_at = unixepoch() * 1000 WHERE claimed_at IS NULL;
END;
CREATE TRIGGER installation_claimed_by_password AFTER INSERT ON passwords BEGIN
  UPDATE installation SET claimed_at = unixepoch() * 1000 WHERE claimed_at IS NULL;
END;
