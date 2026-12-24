-- What can be seen in each photo, as words to search for. Filled in by the Worker's five-minute cron while
-- CONTENT_SEARCH_PER_DAY is above 0; until then the rows only wait.
CREATE TABLE photo_contents (
  photo_id  TEXT PRIMARY KEY REFERENCES photos (id) ON DELETE CASCADE,
  queued_at INTEGER NOT NULL,              -- unix ms; the newest go first, so uploads don't wait behind old photos
  attempts  INTEGER NOT NULL DEFAULT 0,    -- counted before each AI call, so a crash can't lead to endless retries
  retry_at  INTEGER NOT NULL DEFAULT 0,    -- unix ms; not tried again before this
  words     TEXT                           -- " beach sand sea ", or null until the AI has answered
);
CREATE INDEX photo_contents_waiting ON photo_contents (queued_at DESC) WHERE words IS NULL AND attempts < 3;

-- AI calls per UTC day. Kept apart from the photos, so deleting some doesn't free up more calls.
CREATE TABLE content_usage (
  day   TEXT PRIMARY KEY,                  -- YYYY-MM-DD
  calls INTEGER NOT NULL
) WITHOUT ROWID;

INSERT INTO photo_contents (photo_id, queued_at) SELECT id, created_at FROM photos WHERE status = 'ready';
