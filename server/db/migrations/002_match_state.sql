ALTER TABLE matches
  DROP CONSTRAINT IF EXISTS matches_status_check;

ALTER TABLE matches
  ADD CONSTRAINT matches_status_check CHECK (status IN ('live', 'innings_break', 'completed'));

ALTER TABLE matches
  ADD COLUMN IF NOT EXISTS last_seq INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS target INT,
  ADD COLUMN IF NOT EXISTS result TEXT,
  ADD COLUMN IF NOT EXISTS state_json JSONB;
