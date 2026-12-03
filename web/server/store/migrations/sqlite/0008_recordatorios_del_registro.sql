-- 0008 · Recordatorios del registro diario: preferencias por persona (activar, hora) y un recordatorio por persona y
-- día pendiente. Solo fechas y motivos (ripor, azure): nunca el contenido de los registros, por eso van sin cifrar.
-- Tiempos en milisegundos (epoch); `hour` es HH:MM en la zona de la jornada (America/Bogota).
CREATE TABLE IF NOT EXISTS reminder_prefs (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  hour TEXT NOT NULL DEFAULT '18:00' CHECK (hour GLOB '[0-2][0-9]:[0-5][0-9]'),
  last_run_day TEXT CHECK (last_run_day IS NULL OR last_run_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  last_checked_at INTEGER);

CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  reasons TEXT NOT NULL CHECK (reasons IN ('ripor', 'azure', 'ripor,azure')),
  created_at INTEGER NOT NULL,
  -- Sin duplicados: un recordatorio por persona y día.
  UNIQUE (user_id, day));
