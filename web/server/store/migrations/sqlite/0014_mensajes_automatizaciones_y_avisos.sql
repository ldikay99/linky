-- 0014 · Mensajes entre personas, automatizaciones con su historial y avisos.
-- El contenido va cifrado con la clave de su dueña (en un mensaje, quien lo escribe); en claro, solo ids, estado y fechas
-- (epoch en ms).
CREATE TABLE IF NOT EXISTS people_messages (
  id          TEXT PRIMARY KEY,
  from_user   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  to_user     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body        BLOB NOT NULL,
  auto        INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  read_at     INTEGER,
  CHECK (from_user <> to_user)
);
CREATE INDEX IF NOT EXISTS people_messages_to ON people_messages (to_user, from_user, created_at);
CREATE INDEX IF NOT EXISTS people_messages_from ON people_messages (from_user, to_user, created_at);

CREATE TABLE IF NOT EXISTS automations (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body        BLOB NOT NULL,
  active      INTEGER NOT NULL DEFAULT 1,
  next_run_at INTEGER,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS automations_next ON automations (user_id, active, next_run_at);

CREATE TABLE IF NOT EXISTS automation_runs (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  automation_id TEXT NOT NULL REFERENCES automations (id) ON DELETE CASCADE,
  status        TEXT NOT NULL CHECK (status IN ('corriendo', 'hecha', 'espera', 'nada', 'fallida', 'omitida', 'descartada')),
  body          BLOB NOT NULL,
  created_at    INTEGER NOT NULL,
  settled_at    INTEGER
);
CREATE INDEX IF NOT EXISTS automation_runs_of ON automation_runs (user_id, automation_id, created_at);

CREATE TABLE IF NOT EXISTS notices (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('mensaje', 'solicitud', 'recordatorio', 'automatizacion')),
  body        BLOB NOT NULL,
  created_at  INTEGER NOT NULL,
  read_at     INTEGER
);
CREATE INDEX IF NOT EXISTS notices_of ON notices (user_id, created_at);
