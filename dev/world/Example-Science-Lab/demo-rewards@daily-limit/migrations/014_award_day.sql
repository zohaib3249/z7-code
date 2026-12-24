ALTER TABLE awards ADD COLUMN day date;
UPDATE awards SET day = (at AT TIME ZONE 'UTC')::date;
ALTER TABLE awards ALTER COLUMN day SET NOT NULL;
CREATE INDEX awards_user_day ON awards (user_id, day);
