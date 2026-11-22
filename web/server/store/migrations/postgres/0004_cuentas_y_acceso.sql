-- 0004 · Cuentas con contraseña, bloqueo por intentos fallidos, desactivación de cuentas y CSRF guardado como hash.
-- Las sesiones abiertas se cierran: guardaban el CSRF en claro. En el equipo de la persona se vuelven a crear solas.
-- credentials y auth_throttle van sin Row Level Security: se consultan antes de saber quién es la persona y no
-- tienen contenido (como users y sessions).
ALTER TABLE users ADD COLUMN disabled_at timestamptz;

-- Hash argon2id de la contraseña (formato PHC: algoritmo, parámetros, sal y hash). Nunca la contraseña.
CREATE TABLE credentials (
  user_id        uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  password_hash  text NOT NULL CHECK (length(password_hash) <= 255 AND password_hash ~ '^\$argon2id\$v=19\$m=[0-9]+,t=[0-9]+,p=[0-9]+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$'),
  changed_at     timestamptz NOT NULL DEFAULT now()
);

-- Intentos fallidos por cuenta y por IP. La llave es "cuenta:" o "ip:" más el SHA-256 del correo o de la IP.
CREATE TABLE auth_throttle (
  key              text PRIMARY KEY CHECK (key ~ '^(cuenta|ip):[0-9a-f]{64}$'),
  failures         integer NOT NULL CHECK (failures >= 0),
  last_failure_at  timestamptz NOT NULL,
  locked_until     timestamptz
);
CREATE INDEX auth_throttle_last ON auth_throttle (last_failure_at);

DELETE FROM sessions;
ALTER TABLE sessions RENAME COLUMN csrf TO csrf_hash;
ALTER TABLE sessions DROP CONSTRAINT IF EXISTS sessions_csrf_check;
ALTER TABLE sessions ADD CONSTRAINT sessions_csrf_hash_check CHECK (csrf_hash ~ '^[0-9a-f]{64}$');
CREATE INDEX sessions_last_seen ON sessions (last_seen);
