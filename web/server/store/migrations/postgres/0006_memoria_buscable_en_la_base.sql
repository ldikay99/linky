-- 0006 · Búsqueda en la memoria hecha en la base, sin texto en claro: índice de términos con huellas HMAC por persona.
-- Cada término de un recuerdo o fragmento se guarda como HMAC-SHA256 (16 bytes) con la clave memory-mac de la persona:
-- la base puntúa con BM25 sin ver las palabras y la misma palabra de dos personas da huellas distintas.
-- Las filas anteriores quedan con terms NULL; la web las indexa al arrancar (idempotente: solo las que faltan).
-- Sin pgvector: exigiría el vector en claro en la base (un embedding deja reconstruir el texto); la similitud se calcula
-- en la web sobre candidatos acotados.
ALTER TABLE memories
  -- Largo del texto en términos (para BM25). NULL: aún sin indexar.
  ADD COLUMN terms integer CHECK (terms IS NULL OR terms >= 0),
  -- Huella del recuerdo normalizado (solo en fact): detecta duplicados sin descifrar los demás.
  ADD COLUMN digest bytea CHECK (digest IS NULL OR octet_length(digest) = 32),
  ADD CONSTRAINT memories_id_user UNIQUE (id, user_id),
  ADD CONSTRAINT memories_digest_fact CHECK (digest IS NULL OR kind = 'fact');
CREATE INDEX memories_pending ON memories (user_id, id) WHERE terms IS NULL;
CREATE INDEX memories_digest ON memories (user_id, digest) WHERE digest IS NOT NULL;
CREATE INDEX memories_recent_vector ON memories (user_id, created_at DESC) WHERE vector IS NOT NULL;

-- Qué filas de la persona contienen cada término y cuántas veces. Se borran con su fila; la llave compuesta impide
-- colgar un término de una fila de otra persona.
CREATE TABLE memory_terms (
  memory_id  uuid NOT NULL,
  user_id    uuid NOT NULL,
  term       bytea NOT NULL CHECK (octet_length(term) = 16),
  tf         integer NOT NULL CHECK (tf > 0),
  PRIMARY KEY (memory_id, term),
  FOREIGN KEY (memory_id, user_id) REFERENCES memories (id, user_id) ON DELETE CASCADE
);
CREATE INDEX memory_terms_lookup ON memory_terms (user_id, term) INCLUDE (memory_id, tf);
ALTER TABLE memory_terms ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY solo_la_persona ON memory_terms USING (user_id = linky_current_user()) WITH CHECK (user_id = linky_current_user());
