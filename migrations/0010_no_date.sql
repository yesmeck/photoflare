-- Photos nobody can date go after all others. Such a photo has an empty taken_at, which sorts last in every list and in the
-- index photos_timeline as it is. This changes no row: photos from before stay where they are until their owner says so.

-- Where taken_at comes from when date_known = 0. 'name': the file's name. 'file': when the file was last changed.
-- 'none': nowhere, it is empty. NULL: the photo is from before this was kept, and it may even be the time the file was put
-- into the bucket it was imported from.
ALTER TABLE photos ADD COLUMN date_from TEXT;
-- What taken_at would have been without the two rules above, to be able to go back to it.
ALTER TABLE photos ADD COLUMN file_time TEXT;
-- When the owner had this photo's date corrected along with others. Emptied when they undo that or set the date themselves.
ALTER TABLE photos ADD COLUMN redated_at INTEGER;

CREATE INDEX photos_unsure_date ON photos (user_id, id) WHERE date_known = 0 AND date_from IS NULL;
CREATE INDEX photos_redated ON photos (user_id, id) WHERE redated_at IS NOT NULL;
