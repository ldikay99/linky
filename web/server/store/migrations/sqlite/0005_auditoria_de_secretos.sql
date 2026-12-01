-- 0005 · Auditoría de accesos a secretos: proceso (web, cli, mcp) y pid, persona dueña del secreto (NULL: del equipo),
-- nombre lógico del secreto, acción, resultado y almacén. No hay columna para el valor.
-- Sin llave a users (como audit): sobrevive al borrado de la cuenta con solo el id interno. Solo crece.
CREATE TABLE IF NOT EXISTS secret_access (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  actor TEXT NOT NULL CHECK (actor IN ('web', 'cli', 'mcp')),
  pid INTEGER CHECK (pid IS NULL OR pid >= 0),
  secret TEXT NOT NULL CHECK (length(secret) BETWEEN 1 AND 122),
  action TEXT NOT NULL CHECK (action IN ('read', 'write', 'delete')),
  result TEXT NOT NULL CHECK (result IN ('ok', 'missing', 'error')),
  backend TEXT NOT NULL CHECK (length(backend) BETWEEN 1 AND 20),
  at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS secret_access_at ON secret_access(at);
CREATE TRIGGER IF NOT EXISTS secret_access_no_update BEFORE UPDATE ON secret_access
BEGIN SELECT RAISE(ABORT, 'La auditoría no se modifica.'); END;
