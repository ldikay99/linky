-- 0003 · Adjuntos con nombre opaco en disco, huella HMAC por persona y uso por conversación (limpieza de huérfanos).
-- La huella SHA-256 en claro queda solo en los adjuntos del formato anterior; la web los recifra al arrancar
-- (calcula blob y digest con la clave de la persona) y la borra. SQLite no cambia restricciones de columnas con
-- ALTER TABLE: la tabla se reconstruye con los mismos datos.
CREATE TABLE files_v3 (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name BLOB NOT NULL, media_type TEXT NOT NULL, kind TEXT NOT NULL, size INTEGER NOT NULL,
  blob TEXT UNIQUE, digest TEXT, sha256 TEXT, created_at INTEGER NOT NULL,
  -- 1: adjunto del formato anterior que ninguna conversación usaba al recifrarlo; se borra solo por plazo.
  keep_unlinked INTEGER NOT NULL DEFAULT 0,
  UNIQUE (id, user_id),
  CHECK ((blob IS NULL AND digest IS NULL AND sha256 IS NOT NULL) OR (blob IS NOT NULL AND digest IS NOT NULL AND sha256 IS NULL)));
INSERT INTO files_v3 (id, user_id, name, media_type, kind, size, blob, digest, sha256, created_at)
  SELECT id, user_id, name, media_type, kind, size, NULL, NULL, sha256, created_at FROM files;
DROP TABLE files;
ALTER TABLE files_v3 RENAME TO files;
CREATE INDEX files_user ON files(user_id, created_at DESC);
CREATE INDEX files_legacy ON files(user_id) WHERE blob IS NULL;
-- Qué conversación usa cada adjunto. Borrar la conversación borra el enlace; el adjunto que queda sin enlaces se purga.
CREATE TABLE file_links (
  file_id TEXT NOT NULL, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at INTEGER NOT NULL,
  PRIMARY KEY (file_id, conversation_id),
  FOREIGN KEY (file_id, user_id) REFERENCES files(id, user_id) ON DELETE CASCADE);
CREATE INDEX file_links_conversation ON file_links(conversation_id);
