-- 0013 · Solicitudes de una persona a su líder: crear una HU, cerrar una actividad o lo que su rol no puede hacer.
-- El texto y la respuesta van cifrados con la clave de quien pide; en claro, solo ids, estado y fechas (epoch en ms).
CREATE TABLE IF NOT EXISTS leader_requests (
  id TEXT PRIMARY KEY,
  from_user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body BLOB NOT NULL,
  reply BLOB,
  status TEXT NOT NULL DEFAULT 'pendiente' CHECK (status IN ('pendiente', 'hecha', 'rechazada', 'retirada')),
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  CHECK (from_user <> to_user));
CREATE INDEX IF NOT EXISTS leader_requests_to ON leader_requests(to_user, status, created_at);
CREATE INDEX IF NOT EXISTS leader_requests_from ON leader_requests(from_user, created_at);
