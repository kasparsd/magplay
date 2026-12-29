// magplay.db: everything the server saves about itself and its users. The torrent and HLS caches stay plain files.
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// Times are ms since the epoch. Nothing here refers to the torrent cache, so clearing it loses no one's state.
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, face INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, seen_at INTEGER,
    config TEXT NOT NULL DEFAULT '{}', policy TEXT NOT NULL DEFAULT '{}'
  ) STRICT;
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
    device_id TEXT, device_name TEXT, app TEXT, version TEXT, created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL
  ) STRICT;
  -- A film or episode that releases share, and what is needed to show it again
  CREATE TABLE IF NOT EXISTS works (work TEXT PRIMARY KEY, name TEXT NOT NULL, year INTEGER, releases TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS files (
    info_hash TEXT NOT NULL, file_index INTEGER NOT NULL, name TEXT NOT NULL, torrent_name TEXT, work TEXT NOT NULL,
    PRIMARY KEY (info_hash, file_index)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS files_work ON files (work);
  CREATE TABLE IF NOT EXISTS user_files (
    user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE, info_hash TEXT NOT NULL, file_index INTEGER NOT NULL,
    position REAL NOT NULL, duration REAL, completed INTEGER NOT NULL, played_at INTEGER NOT NULL,
    audio_track INTEGER, audio_lang TEXT, subtitle_track INTEGER, subtitle_lang TEXT,
    PRIMARY KEY (user_id, info_hash, file_index)
  ) STRICT;
  -- A torrent removed from the home page, with its last use at the time: a later use lists it again
  CREATE TABLE IF NOT EXISTS user_torrents (
    user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE, info_hash TEXT NOT NULL, removed_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, info_hash)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS plays (
    id INTEGER PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE, info_hash TEXT NOT NULL,
    file_index INTEGER NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL, position REAL NOT NULL,
    completed INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS plays_file ON plays (user_id, info_hash, file_index, ended_at);
  CREATE TABLE IF NOT EXISTS user_works (
    user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE, work TEXT NOT NULL, favorite_at INTEGER, rating REAL,
    liked INTEGER, hidden_at INTEGER, watched INTEGER, marked_at INTEGER,
    PRIMARY KEY (user_id, work)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS lists (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('watchlist', 'playlist')), name TEXT NOT NULL, public INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS lists_watchlist ON lists (user_id) WHERE kind = 'watchlist';
  CREATE TABLE IF NOT EXISTS list_items (
    list_id TEXT NOT NULL REFERENCES lists ON DELETE CASCADE, work TEXT NOT NULL, position INTEGER NOT NULL,
    added_at INTEGER NOT NULL, PRIMARY KEY (list_id, work)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS meta (
    user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE, subject TEXT NOT NULL, key TEXT NOT NULL,
    value TEXT NOT NULL, PRIMARY KEY (user_id, subject, key)
  ) STRICT;
`

export type Database = DatabaseSync

export function openDatabase (dir: string): Database {
  fs.mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(path.join(dir, 'magplay.db'))
  // A commit reaches the disk with the next checkpoint: playback saves every few seconds, and a power cut costs
  // at most the last of them. busy_timeout covers a backup reading the file.
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000')
  db.exec(SCHEMA)
  return db
}

/** Runs the writes together, so a crash leaves all of them or none. */
export function transaction (db: Database, write: () => void): void {
  db.exec('BEGIN IMMEDIATE')
  try {
    write()
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}
