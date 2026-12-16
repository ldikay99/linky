-- 0015 · Equipos conocidos, registro de intentos de ingreso y aviso de ingreso desde un equipo nuevo.
-- Fechas como epoch en ms.
CREATE TABLE known_devices (
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  id_hash     TEXT NOT NULL,
  label       TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  PRIMARY KEY (user_id, id_hash)
);

-- user_id null: el correo no es de ninguna cuenta (no se guarda cuál se escribió).
CREATE TABLE login_attempts (
  id       TEXT PRIMARY KEY,
  user_id  TEXT REFERENCES users (id) ON DELETE CASCADE,
  result   TEXT NOT NULL CHECK (result IN ('entro', 'clave', 'desconocida', 'desactivada', 'bloqueado', 'codigo')),
  ip       TEXT NOT NULL,
  device   TEXT NOT NULL,
  at       INTEGER NOT NULL
);
CREATE INDEX login_attempts_at ON login_attempts (at);

-- SQLite no cambia un CHECK: la tabla de avisos se rehace con la clase nueva.
CREATE TABLE notices_nueva (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('mensaje', 'solicitud', 'recordatorio', 'automatizacion', 'cuenta')),
  body        BLOB NOT NULL,
  created_at  INTEGER NOT NULL,
  read_at     INTEGER
);
INSERT INTO notices_nueva SELECT id, user_id, kind, body, created_at, read_at FROM notices;
DROP TABLE notices;
ALTER TABLE notices_nueva RENAME TO notices;
CREATE INDEX notices_of ON notices (user_id, created_at);
