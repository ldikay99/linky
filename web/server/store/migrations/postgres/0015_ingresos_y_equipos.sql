-- 0015 · Equipos conocidos, registro de intentos de ingreso y aviso de ingreso desde un equipo nuevo.
-- known_devices y login_attempts van sin Row Level Security: se usan antes de saber quién es la persona y no tienen
-- contenido (como users y sessions). Fechas como epoch en ms.
CREATE TABLE known_devices (
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  id_hash     text NOT NULL CHECK (id_hash ~ '^[0-9a-f]{64}$'),
  label       text NOT NULL CHECK (length(label) <= 80),
  created_at  bigint NOT NULL,
  last_seen   bigint NOT NULL,
  PRIMARY KEY (user_id, id_hash)
);

-- user_id null: el correo no es de ninguna cuenta (no se guarda cuál se escribió).
CREATE TABLE login_attempts (
  id       uuid PRIMARY KEY,
  user_id  uuid REFERENCES users (id) ON DELETE CASCADE,
  result   text NOT NULL CHECK (result IN ('entro', 'clave', 'desconocida', 'desactivada', 'bloqueado', 'codigo')),
  ip       text NOT NULL CHECK (length(ip) <= 64),
  device   text NOT NULL CHECK (length(device) <= 80),
  at       bigint NOT NULL
);
CREATE INDEX login_attempts_at ON login_attempts (at);

-- Los intentos se cuentan también por equipo conocido y por cuenta desde una dirección: un tercero que falla desde otro
-- lugar no deja por fuera a la persona. En esas llaves van primero 32 caracteres de la huella de la cuenta.
ALTER TABLE auth_throttle DROP CONSTRAINT auth_throttle_key_check;
ALTER TABLE auth_throttle ADD CONSTRAINT auth_throttle_key_check CHECK (key ~ '^(cuenta|ip|par|equipo):[0-9a-f]{64}$');

ALTER TABLE notices DROP CONSTRAINT notices_kind_check;
ALTER TABLE notices ADD CONSTRAINT notices_kind_check CHECK (kind IN ('mensaje', 'solicitud', 'recordatorio', 'automatizacion', 'cuenta'));
