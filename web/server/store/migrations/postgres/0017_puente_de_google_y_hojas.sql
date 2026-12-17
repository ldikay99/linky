-- 0017 · Puente de Google (Apps Script), hojas de cálculo del equipo, enlace de Google Chat y códigos de un solo uso.
-- El contenido va cifrado con la clave de su dueña; en claro, solo ids, tipo, estado y fechas (epoch en ms). De las llaves y
-- los códigos se guarda solo su huella. Row Level Security: cada quien ve lo suyo, y una hoja compartida, quien la comparte
-- y a quien se la comparten.
CREATE TABLE connect_codes (
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  purpose     text NOT NULL CHECK (purpose IN ('google', 'ripor')),
  code_hash   text NOT NULL,
  expires_at  bigint NOT NULL,
  PRIMARY KEY (user_id, purpose)
);
ALTER TABLE connect_codes ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY solo_la_persona ON connect_codes USING (user_id = linky_current_user()) WITH CHECK (user_id = linky_current_user());

CREATE TABLE google_bridges (
  user_id       uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  key_hash      text NOT NULL,
  body          bytea NOT NULL,
  connected_at  bigint NOT NULL,
  seen_at       bigint NOT NULL
);
ALTER TABLE google_bridges ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY solo_la_persona ON google_bridges USING (user_id = linky_current_user()) WITH CHECK (user_id = linky_current_user());

CREATE TABLE google_data (
  user_id   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind      text NOT NULL CHECK (kind IN ('calendario', 'correo')),
  day       text NOT NULL,
  body      bytea NOT NULL,
  read_at   bigint NOT NULL,
  PRIMARY KEY (user_id, kind, day)
);
ALTER TABLE google_data ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY solo_la_persona ON google_data USING (user_id = linky_current_user()) WITH CHECK (user_id = linky_current_user());

CREATE TABLE google_tasks (
  id          uuid PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('hoja_info', 'hoja_leer', 'hoja_aplicar')),
  status      text NOT NULL CHECK (status IN ('propuesta', 'pendiente', 'entregada', 'hecha', 'cambio', 'rechazada', 'incierta', 'vencida', 'fallida')),
  body        bytea NOT NULL,
  result      bytea,
  created_at  bigint NOT NULL,
  sent_at     bigint,
  settled_at  bigint
);
CREATE INDEX google_tasks_of ON google_tasks (user_id, status, created_at);
ALTER TABLE google_tasks ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY solo_la_persona ON google_tasks USING (user_id = linky_current_user()) WITH CHECK (user_id = linky_current_user());

CREATE TABLE sheets (
  id          uuid PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body        bytea NOT NULL,
  created_at  bigint NOT NULL,
  updated_at  bigint NOT NULL
);
CREATE INDEX sheets_of ON sheets (user_id, created_at);
ALTER TABLE sheets ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY solo_la_persona ON sheets USING (user_id = linky_current_user()) WITH CHECK (user_id = linky_current_user());

CREATE TABLE sheet_shares (
  id          uuid PRIMARY KEY,
  sheet_id    uuid NOT NULL REFERENCES sheets (id) ON DELETE CASCADE,
  from_user   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  to_user     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body        bytea NOT NULL,
  created_at  bigint NOT NULL
);
CREATE INDEX sheet_shares_to ON sheet_shares (to_user, created_at);
CREATE INDEX sheet_shares_from ON sheet_shares (from_user, sheet_id);
ALTER TABLE sheet_shares ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
-- La ven las dos; solo quien comparte la crea, la cambia o la quita.
CREATE POLICY las_dos_la_ven ON sheet_shares FOR SELECT USING (linky_current_user() IN (from_user, to_user));
CREATE POLICY solo_quien_comparte_crea ON sheet_shares FOR INSERT WITH CHECK (from_user = linky_current_user());
CREATE POLICY solo_quien_comparte_cambia ON sheet_shares FOR UPDATE USING (from_user = linky_current_user()) WITH CHECK (from_user = linky_current_user());
CREATE POLICY solo_quien_comparte_quita ON sheet_shares FOR DELETE USING (from_user = linky_current_user());

CREATE TABLE chat_spaces (
  user_id     uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  body        bytea NOT NULL,
  updated_at  bigint NOT NULL
);
ALTER TABLE chat_spaces ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY solo_la_persona ON chat_spaces USING (user_id = linky_current_user()) WITH CHECK (user_id = linky_current_user());

-- Ajustes de la plataforma que pone el admin (no son de una persona ni secretos).
CREATE TABLE platform_settings (
  name        text PRIMARY KEY,
  value       text NOT NULL,
  updated_at  bigint NOT NULL
);

-- Auditoría de secretos: entran google.account (cuenta conectada por OAuth) y google.chat-webhook (enlace de un espacio).
ALTER TABLE secret_access DROP CONSTRAINT secret_access_secret_check;
ALTER TABLE secret_access ADD CONSTRAINT secret_access_secret_check
  CHECK (secret ~ '^(azure\.pat|azure\.web-session|ripor\.session|google\.calendar-ical|google\.account|google\.chat-webhook|web\.master-key|web\.vault-key|ai\.api-key|database\.password|other)(:[a-z0-9._-]{1,80})?$');
