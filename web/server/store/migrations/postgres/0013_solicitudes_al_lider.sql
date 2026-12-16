-- 0013 · Solicitudes de una persona a su líder: crear una HU, cerrar una actividad o lo que su rol no puede hacer.
-- El texto y la respuesta van cifrados con la clave de quien pide; en claro, solo ids, estado y fechas.
-- Row Level Security: la ven quien la pide y quien la recibe, nadie más.
CREATE TABLE leader_requests (
  id           uuid PRIMARY KEY,
  from_user    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  to_user      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body         bytea NOT NULL,
  reply        bytea,
  status       text NOT NULL DEFAULT 'pendiente' CHECK (status IN ('pendiente', 'hecha', 'rechazada', 'retirada')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  resolved_at  timestamptz,
  CHECK (from_user <> to_user)
);
CREATE INDEX leader_requests_to ON leader_requests (to_user, status, created_at);
CREATE INDEX leader_requests_from ON leader_requests (from_user, created_at);

ALTER TABLE leader_requests ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY solo_las_dos_personas ON leader_requests
  USING (linky_current_user() IN (from_user, to_user)) WITH CHECK (linky_current_user() IN (from_user, to_user));
