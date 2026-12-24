-- What each picture looks like, to find copies that aren't byte for byte the same. Photos without a row here, or with
-- `compared` = 0, are caught up on by the Similar photos page. A table of its own, so `photos` stays as it is.
CREATE TABLE fingerprints (
  photo_id TEXT PRIMARY KEY REFERENCES photos (id) ON DELETE CASCADE,
  user_id  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- A 64-bit fingerprint in four 16-bit quarters, each with an index to look it up by. Null: too plain to compare.
  q0 INTEGER,
  q1 INTEGER,
  q2 INTEGER,
  q3 INTEGER,
  compared INTEGER NOT NULL DEFAULT 0,     -- 1 once it was looked up among the others
  group_id TEXT,                           -- shared by similar photos; null while there are none
  kept     INTEGER NOT NULL DEFAULT 0      -- 1 once the person looked at the group and chose to keep them all
) WITHOUT ROWID;
CREATE INDEX fingerprints_q0 ON fingerprints (user_id, q0);
CREATE INDEX fingerprints_q1 ON fingerprints (user_id, q1);
CREATE INDEX fingerprints_q2 ON fingerprints (user_id, q2);
CREATE INDEX fingerprints_q3 ON fingerprints (user_id, q3);
CREATE INDEX fingerprints_group ON fingerprints (user_id, group_id) WHERE group_id IS NOT NULL;
