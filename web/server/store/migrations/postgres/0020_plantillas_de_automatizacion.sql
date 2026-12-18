-- 0020 · Plantillas de automatización de cada persona y las que un líder comparte con su equipo.
-- El contenido va cifrado con la clave de su dueña; la copia compartida, con la de quien la comparte. Las de fábrica no
-- están aquí: son datos del servidor. Row Level Security: cada quien ve las suyas; una compartida, quien la comparte y
-- quien la recibe, y solo quien comparte la crea, la cambia o la quita.
CREATE TABLE automation_templates (
  id          uuid PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body        bytea NOT NULL,
  created_at  bigint NOT NULL,
  updated_at  bigint NOT NULL
);
CREATE INDEX automation_templates_of ON automation_templates (user_id, created_at);
ALTER TABLE automation_templates ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY solo_la_persona ON automation_templates USING (user_id = linky_current_user()) WITH CHECK (user_id = linky_current_user());

CREATE TABLE automation_template_shares (
  id           uuid PRIMARY KEY,
  template_id  uuid NOT NULL REFERENCES automation_templates (id) ON DELETE CASCADE,
  from_user    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  to_user      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body         bytea NOT NULL,
  created_at   bigint NOT NULL,
  CHECK (from_user <> to_user)
);
CREATE INDEX automation_template_shares_to ON automation_template_shares (to_user, created_at);
CREATE INDEX automation_template_shares_from ON automation_template_shares (from_user, template_id);
ALTER TABLE automation_template_shares ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY las_dos_la_ven ON automation_template_shares FOR SELECT USING (linky_current_user() IN (from_user, to_user));
CREATE POLICY solo_quien_comparte_crea ON automation_template_shares FOR INSERT WITH CHECK (from_user = linky_current_user());
CREATE POLICY solo_quien_comparte_cambia ON automation_template_shares FOR UPDATE USING (from_user = linky_current_user()) WITH CHECK (from_user = linky_current_user());
CREATE POLICY solo_quien_comparte_quita ON automation_template_shares FOR DELETE USING (from_user = linky_current_user());
