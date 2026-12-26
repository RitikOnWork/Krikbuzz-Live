CREATE TABLE IF NOT EXISTS innings_summaries (
  id BIGSERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  game_no INT NOT NULL DEFAULT 1,
  innings INT NOT NULL,
  highlights JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (match_id, game_no, innings)
);
