-- 0020 · Plantillas de automatización de cada persona y las que un líder comparte con su equipo.
-- El contenido va cifrado con la clave de su dueña; la copia compartida, con la de quien la comparte. Las de fábrica no
-- están aquí: son datos del servidor.
CREATE TABLE IF NOT EXISTS automation_templates (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body        BLOB NOT NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS automation_templates_of ON automation_templates (user_id, created_at);

CREATE TABLE IF NOT EXISTS automation_template_shares (
  id           TEXT PRIMARY KEY,
  template_id  TEXT NOT NULL REFERENCES automation_templates (id) ON DELETE CASCADE,
  from_user    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  to_user      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body         BLOB NOT NULL,
  created_at   INTEGER NOT NULL,
  CHECK (from_user <> to_user)
);
CREATE INDEX IF NOT EXISTS automation_template_shares_to ON automation_template_shares (to_user, created_at);
CREATE INDEX IF NOT EXISTS automation_template_shares_from ON automation_template_shares (from_user, template_id);
