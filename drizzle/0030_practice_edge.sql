ALTER TABLE song_practice_tracks ADD COLUMN analysis_key text NOT NULL DEFAULT 'legacy';
--> statement-breakpoint
ALTER TABLE song_practice_tracks ADD COLUMN analysis_error text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS song_practice_results (
  version text NOT NULL REFERENCES song_practice_tracks(version) ON DELETE CASCADE,
  cache_key text NOT NULL,
  attempt integer NOT NULL,
  melody text NOT NULL,
  PRIMARY KEY (version, cache_key)
);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS invalidate_practice_pair BEFORE DELETE ON song_practice_tracks
WHEN OLD.kind = 'backing'
BEGIN
  UPDATE song_practice_tracks SET status = 'ready', analysis_key = 'edge11:direct',
    analysis_error = NULL, progress = 100, started_at = started_at + 1,
    melody = (SELECT r.melody FROM song_practice_results r
      WHERE r.version = song_practice_tracks.version AND r.cache_key = 'edge11:direct')
    WHERE song_id = OLD.song_id AND kind = 'original' AND analysis_key = 'edge11:paired:' || OLD.version
      AND EXISTS (SELECT 1 FROM song_practice_results r
        WHERE r.version = song_practice_tracks.version AND r.cache_key = 'edge11:direct');
  UPDATE song_practice_tracks SET status = 'failed', analysis_key = 'edge11:auto',
    analysis_error = NULL, progress = 0, started_at = started_at + 1, melody = '[]'
    WHERE song_id = OLD.song_id AND kind = 'original' AND analysis_key = 'edge11:paired:' || OLD.version;
  DELETE FROM song_practice_stems WHERE (version, attempt) IN
    (SELECT version, attempt FROM song_practice_results WHERE cache_key = 'edge11:paired:' || OLD.version);
  DELETE FROM song_practice_results WHERE cache_key = 'edge11:paired:' || OLD.version;
END;
