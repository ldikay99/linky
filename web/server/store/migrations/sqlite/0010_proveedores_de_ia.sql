-- 0010 · Proveedores de IA que conecta el administrador, qué usa cada tarea y consumo de tokens por persona.
-- ai_providers: la llave va cifrada (AES-GCM con la clave de la plataforma); en claro solo su comienzo enmascarado,
-- la región, el modelo elegido, los modelos que ofreció y el resultado de la última prueba.
-- ai_settings: una sola fila con qué proveedor hace cada tarea (JSON).
-- ai_usage: llamadas y tokens por persona, día, proveedor, modelo y uso; sin contenido. Tiempos en milisegundos.
CREATE TABLE IF NOT EXISTS ai_providers (
  provider TEXT PRIMARY KEY CHECK (provider IN ('openai', 'anthropic', 'gemini', 'vertex', 'deepseek')),
  secret BLOB NOT NULL,
  key_hint TEXT NOT NULL,
  location TEXT,
  model TEXT NOT NULL,
  models TEXT NOT NULL DEFAULT '[]',
  test_ok INTEGER CHECK (test_ok IS NULL OR test_ok IN (0, 1)),
  test_at INTEGER,
  test_message TEXT,
  updated_at INTEGER NOT NULL,
  updated_by TEXT);

CREATE TABLE IF NOT EXISTS ai_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  settings TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT);

CREATE TABLE IF NOT EXISTS ai_usage (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('chat', 'resumen', 'adjuntos', 'memoria', 'dictado')),
  calls INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day, provider, model, purpose));
CREATE INDEX IF NOT EXISTS ai_usage_day ON ai_usage (day);
