index cards_status
CREATE INDEX cards_status ON cards (status, fetched_at)

index cards_uid
CREATE INDEX cards_uid ON cards (uid) WHERE uid IS NOT NULL

index events_card
CREATE INDEX events_card ON events (card, at)

table cards
CREATE TABLE cards (no INTEGER PRIMARY KEY, link_hash TEXT NOT NULL UNIQUE, ext TEXT NOT NULL,
    content_type TEXT NOT NULL, byte_size INTEGER NOT NULL, image_sha256 TEXT NOT NULL, kuro_last_modified INTEGER NOT NULL,
    fetched_at INTEGER NOT NULL, status TEXT NOT NULL, reject_reason TEXT, image_erased_at INTEGER, uid INTEGER, resonator INTEGER,
    build TEXT, read_ver TEXT, source TEXT NOT NULL DEFAULT 'kuro')

table events
CREATE TABLE events (card INTEGER NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, actor TEXT, data TEXT)

table meta
CREATE TABLE meta (k TEXT PRIMARY KEY, v) WITHOUT ROWID

table reads
CREATE TABLE reads (card INTEGER NOT NULL, parser_ver TEXT NOT NULL, outcome TEXT NOT NULL, uid INTEGER,
    resonator INTEGER, at INTEGER NOT NULL, PRIMARY KEY (card, parser_ver)) WITHOUT ROWID