-- 0008 · Recordatorios del registro diario: preferencias por persona (activar, hora) y un recordatorio por persona y
-- día pendiente. Solo fechas y motivos (ripor, azure): nunca el contenido de los registros, por eso van sin cifrar.
-- `hour` es HH:MM en la zona de la jornada (America/Bogota). Con Row Level Security por persona, como el contenido:
-- el admin ve el resumen consultando persona por persona desde la web, no por un permiso especial en la base.
CREATE TABLE reminder_prefs (
  user_id          uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  enabled          boolean NOT NULL DEFAULT true,
  hour             text NOT NULL DEFAULT '18:00' CHECK (hour ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  last_run_day     text CHECK (last_run_day IS NULL OR last_run_day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  last_checked_at  timestamptz
);

CREATE TABLE reminders (
  id          uuid PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  day         text NOT NULL CHECK (day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  reasons     text NOT NULL CHECK (reasons IN ('ripor', 'azure', 'ripor,azure')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  -- Sin duplicados: un recordatorio por persona y día.
  UNIQUE (user_id, day)
);

ALTER TABLE reminder_prefs ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE reminders ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY solo_la_persona ON reminder_prefs USING (user_id = linky_current_user()) WITH CHECK (user_id = linky_current_user());
CREATE POLICY solo_la_persona ON reminders USING (user_id = linky_current_user()) WITH CHECK (user_id = linky_current_user());
