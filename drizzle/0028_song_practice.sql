CREATE TABLE IF NOT EXISTS song_practice_tracks (
  song_id text NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('original', 'backing')),
  version text NOT NULL UNIQUE,
  name text NOT NULL,
  mime text NOT NULL,
  size integer NOT NULL,
  offset_ms integer NOT NULL DEFAULT 0,
  aligned_with text,
  status text NOT NULL DEFAULT 'idle',
  progress integer NOT NULL DEFAULT 0,
  started_at integer NOT NULL DEFAULT 0,
  heartbeat_at integer NOT NULL DEFAULT 0,
  melody text NOT NULL DEFAULT '[]',
  PRIMARY KEY (song_id, kind)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS song_practice_chunks (
  version text NOT NULL REFERENCES song_practice_tracks(version) ON DELETE CASCADE,
  part integer NOT NULL,
  data blob NOT NULL,
  PRIMARY KEY (version, part)
);
