-- 0015 · Versiones de los documentos que arma el asistente: de qué documento viene cada archivo (root_id), de cuál versión salió
-- (from_id), su número y, cifrado con la clave de la persona, el contenido con el que se arma y qué cambió. Se borra con su archivo.
-- Fechas en epoch (ms). Row Level Security: cada quien ve lo suyo.
CREATE TABLE file_docs (
  file_id     uuid PRIMARY KEY,
  user_id     uuid NOT NULL,
  root_id     uuid NOT NULL,
  from_id     uuid,
  version     integer NOT NULL,
  body        bytea NOT NULL,
  created_at  bigint NOT NULL,
  FOREIGN KEY (file_id, user_id) REFERENCES files (id, user_id) ON DELETE CASCADE
);
CREATE INDEX file_docs_root ON file_docs (user_id, root_id, version);
ALTER TABLE file_docs ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY solo_la_persona ON file_docs USING (user_id = linky_current_user()) WITH CHECK (user_id = linky_current_user());

-- Los tipos de adjunto que la web ya recibe (correos, audio, video y documentos de otras aplicaciones) y que 0001 no conocía.
ALTER TABLE files DROP CONSTRAINT files_kind_check;
ALTER TABLE files ADD CONSTRAINT files_kind_check CHECK (kind IN ('image', 'pdf', 'word', 'sheet', 'slides', 'text', 'email', 'audio', 'video', 'doc'));
