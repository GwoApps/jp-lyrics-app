CREATE TABLE IF NOT EXISTS song_practice_stems (
  version text NOT NULL REFERENCES song_practice_tracks(version) ON DELETE CASCADE,
  attempt integer NOT NULL,
  part integer NOT NULL,
  size integer NOT NULL,
  data blob NOT NULL,
  PRIMARY KEY (version, attempt, part)
);
