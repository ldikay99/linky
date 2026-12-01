-- 0003 · Adjuntos con nombre opaco en disco, huella HMAC por persona y uso por conversación (limpieza de huérfanos).
-- La huella SHA-256 en claro queda solo en los adjuntos del formato anterior; la web los recifra al arrancar
-- (calcula blob y digest con la clave de la persona) y la borra.
ALTER TABLE files
  ALTER COLUMN sha256 DROP NOT NULL,
  ADD COLUMN blob text UNIQUE CHECK (blob ~ '^[0-9a-f]{64}$'),
  ADD COLUMN digest text CHECK (digest ~ '^[0-9a-f]{64}$'),
  -- true: adjunto del formato anterior que ninguna conversación usaba al recifrarlo; se borra solo por plazo.
  ADD COLUMN keep_unlinked boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT files_id_user UNIQUE (id, user_id),
  ADD CONSTRAINT files_formato CHECK (
    (blob IS NULL AND digest IS NULL AND sha256 IS NOT NULL) OR (blob IS NOT NULL AND digest IS NOT NULL AND sha256 IS NULL));
CREATE INDEX files_legacy ON files (user_id) WHERE blob IS NULL;

-- Qué conversación usa cada adjunto. Borrar la conversación borra el enlace; el adjunto que queda sin enlaces se purga.
-- Llaves compuestas: un adjunto solo se enlaza a una conversación de su misma persona.
CREATE TABLE file_links (
  file_id          uuid NOT NULL,
  conversation_id  uuid NOT NULL,
  user_id          uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (file_id, conversation_id),
  FOREIGN KEY (file_id, user_id) REFERENCES files (id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (conversation_id, user_id) REFERENCES conversations (id, user_id) ON DELETE CASCADE
);
CREATE INDEX file_links_conversation ON file_links (conversation_id);
ALTER TABLE file_links ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY solo_la_persona ON file_links USING (user_id = linky_current_user()) WITH CHECK (user_id = linky_current_user());
