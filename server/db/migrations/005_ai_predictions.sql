CREATE TABLE IF NOT EXISTS ai_predictions (
  id BIGSERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  game_no INT NOT NULL,
  innings INT NOT NULL,
  over INT NOT NULL,
  bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  conf_0_5 INT NOT NULL,
  conf_6_10 INT NOT NULL,
  conf_11_plus INT NOT NULL,
  reason TEXT NOT NULL,
  points INT,
  actual_runs INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (match_id, game_no, innings, over)
);

CREATE INDEX IF NOT EXISTS idx_ai_predictions_match_game ON ai_predictions (match_id, game_no, innings, over);
