-- Whether taken_at is really when the photo was taken. 1: the camera recorded it, or a person set it. 0: the file had no
-- date, so it is only when the file last changed. NULL: uploaded before this was kept, so nobody knows.
ALTER TABLE photos ADD COLUMN date_known INTEGER;
