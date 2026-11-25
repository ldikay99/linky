-- 0006 · Búsqueda en la memoria hecha en la base, sin texto en claro: índice de términos con huellas HMAC por persona.
-- Mismo modelo que en PostgreSQL (ver su 0006). Las filas anteriores quedan con terms NULL; la web las indexa al
-- arrancar (idempotente: solo las que faltan).
ALTER TABLE memories ADD COLUMN terms INTEGER;
ALTER TABLE memories ADD COLUMN digest BLOB;
CREATE INDEX memories_pending ON memories (id) WHERE terms IS NULL;
CREATE INDEX memories_digest ON memories (user_id, digest) WHERE digest IS NOT NULL;
CREATE INDEX memories_recent_vector ON memories (user_id, created_at DESC) WHERE vector IS NOT NULL;
CREATE TABLE memory_terms (
  memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  term BLOB NOT NULL,
  tf INTEGER NOT NULL,
  PRIMARY KEY (memory_id, term)
) WITHOUT ROWID;
CREATE INDEX memory_terms_lookup ON memory_terms (user_id, term, memory_id, tf);
