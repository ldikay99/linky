-- 0005 · Auditoría de accesos a secretos: proceso (web, cli, mcp) y pid, persona dueña del secreto (NULL: del equipo),
-- nombre lógico del secreto, acción, resultado y almacén. No hay columna para el valor y el nombre sale de una lista fija
-- (la de agent/lib/security/secretAudit.ts), con un ámbito opcional.
-- Sin llave a users (como audit): sobrevive al borrado de la cuenta con solo el id interno. Sin Row Level Security:
-- solo la consulta el admin y no tiene contenido de la persona. Solo crece, con el mismo disparador de audit.
CREATE TABLE secret_access (
  id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id  uuid,
  actor    text NOT NULL CHECK (actor IN ('web', 'cli', 'mcp')),
  pid      integer CHECK (pid IS NULL OR pid >= 0),
  secret   text NOT NULL CHECK (secret ~ '^(azure\.pat|azure\.web-session|ripor\.session|web\.master-key|web\.vault-key|ai\.api-key|database\.password|other)(:[a-z0-9._-]{1,80})?$'),
  action   text NOT NULL CHECK (action IN ('read', 'write', 'delete')),
  result   text NOT NULL CHECK (result IN ('ok', 'missing', 'error')),
  backend  text NOT NULL CHECK (backend ~ '^[a-z]{1,20}$'),
  at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX secret_access_at ON secret_access (at);
CREATE INDEX secret_access_user ON secret_access (user_id, at DESC) WHERE user_id IS NOT NULL;
CREATE TRIGGER secret_access_no_update BEFORE UPDATE ON secret_access FOR EACH STATEMENT EXECUTE FUNCTION audit_append_only();
