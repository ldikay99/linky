-- 0017 · Puente de Google (Apps Script), hojas de cálculo del equipo, enlace de Google Chat y códigos de un solo uso.
-- El contenido va cifrado con la clave de su dueña; en claro, solo ids, tipo, estado y fechas (epoch en ms). De las llaves y
-- los códigos se guarda solo su huella.
CREATE TABLE IF NOT EXISTS connect_codes (
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  purpose     TEXT NOT NULL CHECK (purpose IN ('google', 'ripor')),
  code_hash   TEXT NOT NULL,
  expires_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, purpose)
);

CREATE TABLE IF NOT EXISTS google_bridges (
  user_id       TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  key_hash      TEXT NOT NULL,
  body          BLOB NOT NULL,
  connected_at  INTEGER NOT NULL,
  seen_at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS google_data (
  user_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind      TEXT NOT NULL CHECK (kind IN ('calendario', 'correo')),
  day       TEXT NOT NULL,
  body      BLOB NOT NULL,
  read_at   INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind, day)
);

CREATE TABLE IF NOT EXISTS google_tasks (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('hoja_info', 'hoja_leer', 'hoja_aplicar')),
  status      TEXT NOT NULL CHECK (status IN ('propuesta', 'pendiente', 'entregada', 'hecha', 'cambio', 'rechazada', 'incierta', 'vencida', 'fallida')),
  body        BLOB NOT NULL,
  result      BLOB,
  created_at  INTEGER NOT NULL,
  sent_at     INTEGER,
  settled_at  INTEGER
);
CREATE INDEX IF NOT EXISTS google_tasks_of ON google_tasks (user_id, status, created_at);

CREATE TABLE IF NOT EXISTS sheets (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body        BLOB NOT NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sheets_of ON sheets (user_id, created_at);

CREATE TABLE IF NOT EXISTS sheet_shares (
  id          TEXT PRIMARY KEY,
  sheet_id    TEXT NOT NULL REFERENCES sheets (id) ON DELETE CASCADE,
  from_user   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  to_user     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body        BLOB NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sheet_shares_to ON sheet_shares (to_user, created_at);
CREATE INDEX IF NOT EXISTS sheet_shares_from ON sheet_shares (from_user, sheet_id);

CREATE TABLE IF NOT EXISTS chat_spaces (
  user_id     TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  body        BLOB NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- Ajustes de la plataforma que pone el admin (no son de una persona ni secretos).
CREATE TABLE IF NOT EXISTS platform_settings (
  name        TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  INTEGER NOT NULL
);
