-- 1 once a file was searched for a location by an app that knows how to for its type. What came before starts at 0, so
-- the map can offer to look at those files again.
ALTER TABLE photos ADD COLUMN place_read INTEGER NOT NULL DEFAULT 0;
CREATE INDEX photos_located ON photos (user_id, lat, lon) WHERE lat IS NOT NULL;
CREATE INDEX photos_place_unread ON photos (user_id, id) WHERE lat IS NULL AND place_read = 0;
