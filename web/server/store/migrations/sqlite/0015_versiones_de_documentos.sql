-- 0015 · Versiones de los documentos que arma el asistente: de qué documento viene cada archivo (root_id), de cuál versión salió
-- (from_id), su número y, cifrado con la clave de la persona, el contenido con el que se arma y qué cambió. Se borra con su archivo.
CREATE TABLE file_docs (
  file_id     TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  root_id     TEXT NOT NULL,
  from_id     TEXT,
  version     INTEGER NOT NULL,
  body        BLOB NOT NULL,
  created_at  INTEGER NOT NULL,
  FOREIGN KEY (file_id, user_id) REFERENCES files(id, user_id) ON DELETE CASCADE);
CREATE INDEX file_docs_root ON file_docs(user_id, root_id, version);
