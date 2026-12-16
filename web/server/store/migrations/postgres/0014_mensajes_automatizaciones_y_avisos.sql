-- 0014 · Mensajes entre personas, automatizaciones con su historial y avisos.
-- El contenido va cifrado con la clave de su dueña (en un mensaje, quien lo escribe); en claro, solo ids, estado y fechas
-- (epoch en ms). Row Level Security: cada quien ve lo suyo, y un mensaje, solo quien lo escribe y quien lo recibe.
CREATE TABLE people_messages (
  id          uuid PRIMARY KEY,
  from_user   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  to_user     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body        bytea NOT NULL,
  auto        integer NOT NULL DEFAULT 0,
  created_at  bigint NOT NULL,
  read_at     bigint,
  CHECK (from_user <> to_user)
);
CREATE INDEX people_messages_to ON people_messages (to_user, from_user, created_at);
CREATE INDEX people_messages_from ON people_messages (from_user, to_user, created_at);
ALTER TABLE people_messages ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY solo_las_dos_personas ON people_messages
  USING (linky_current_user() IN (from_user, to_user)) WITH CHECK (linky_current_user() IN (from_user, to_user));

CREATE TABLE automations (
  id          uuid PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body        bytea NOT NULL,
  active      integer NOT NULL DEFAULT 1,
  next_run_at bigint,
  created_at  bigint NOT NULL,
  updated_at  bigint NOT NULL
);
CREATE INDEX automations_next ON automations (user_id, active, next_run_at);
ALTER TABLE automations ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY solo_la_persona ON automations USING (user_id = linky_current_user()) WITH CHECK (user_id = linky_current_user());

CREATE TABLE automation_runs (
  id            uuid PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  automation_id uuid NOT NULL REFERENCES automations (id) ON DELETE CASCADE,
  status        text NOT NULL CHECK (status IN ('corriendo', 'hecha', 'espera', 'nada', 'fallida', 'omitida', 'descartada')),
  body          bytea NOT NULL,
  created_at    bigint NOT NULL,
  settled_at    bigint
);
CREATE INDEX automation_runs_of ON automation_runs (user_id, automation_id, created_at);
ALTER TABLE automation_runs ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY solo_la_persona ON automation_runs USING (user_id = linky_current_user()) WITH CHECK (user_id = linky_current_user());

CREATE TABLE notices (
  id          uuid PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('mensaje', 'solicitud', 'recordatorio', 'automatizacion')),
  body        bytea NOT NULL,
  created_at  bigint NOT NULL,
  read_at     bigint
);
CREATE INDEX notices_of ON notices (user_id, created_at);
ALTER TABLE notices ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY solo_la_persona ON notices USING (user_id = linky_current_user()) WITH CHECK (user_id = linky_current_user());
