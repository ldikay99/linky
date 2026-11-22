-- 0004 · Cuentas con contraseña, bloqueo por intentos fallidos, desactivación de cuentas y CSRF guardado como hash.
-- Las sesiones abiertas se cierran: guardaban el CSRF en claro. En el equipo de la persona se vuelven a crear solas.
ALTER TABLE users ADD COLUMN disabled_at INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique ON users(lower(email)) WHERE email IS NOT NULL;

-- Hash argon2id de la contraseña (formato PHC: algoritmo, parámetros, sal y hash). Nunca la contraseña.
CREATE TABLE IF NOT EXISTS credentials (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  password_hash TEXT NOT NULL, changed_at INTEGER NOT NULL);

-- Intentos fallidos por cuenta y por IP. La llave es "cuenta:" o "ip:" más el SHA-256 del correo o de la IP.
CREATE TABLE IF NOT EXISTS auth_throttle (
  key TEXT PRIMARY KEY, failures INTEGER NOT NULL, last_failure_at INTEGER NOT NULL, locked_until INTEGER);
CREATE INDEX IF NOT EXISTS auth_throttle_last ON auth_throttle(last_failure_at);

DELETE FROM sessions;
ALTER TABLE sessions RENAME COLUMN csrf TO csrf_hash;
CREATE INDEX IF NOT EXISTS sessions_last_seen ON sessions(last_seen);
