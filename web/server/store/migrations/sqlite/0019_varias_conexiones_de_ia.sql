-- 0019 · Varias conexiones de IA por proveedor.
-- ai_connections reemplaza a ai_providers (una llave por proveedor): cada conexión tiene su id, su nombre, su orden
-- (la primera es la principal; las demás, de respaldo en ese orden), su llave cifrada, su modelo y su última prueba.
-- La llave de cada proveedor pasa tal cual como su primera conexión: su id es el nombre del proveedor y su AAD
-- (ai-provider:<id>) no cambia, así que el mismo cifrado abre sin volver a cifrar. Las nuevas llevan un id propio.
-- ai_usage suma la conexión que respondió (las filas anteriores quedan con la conexión de su proveedor).
CREATE TABLE ai_connections (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 80),
  provider TEXT NOT NULL CHECK (provider IN ('openai', 'anthropic', 'gemini', 'vertex', 'deepseek')),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  position INTEGER NOT NULL DEFAULT 0,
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
CREATE INDEX ai_connections_orden ON ai_connections (position);

INSERT INTO ai_connections (id, provider, name, position, secret, key_hint, location, model, models, test_ok, test_at, test_message, updated_at, updated_by)
SELECT provider, provider,
  CASE provider WHEN 'openai' THEN 'OpenAI' WHEN 'anthropic' THEN 'Anthropic (Claude)' WHEN 'gemini' THEN 'Gemini' WHEN 'vertex' THEN 'Vertex AI (Google Cloud)' ELSE 'DeepSeek' END,
  row_number() OVER (ORDER BY CASE WHEN provider = (SELECT json_extract(settings, '$.chat') FROM ai_settings WHERE id = 1) THEN 0 ELSE 1 END, provider) - 1,
  secret, key_hint, location, model, models, test_ok, test_at, test_message, updated_at, updated_by
FROM ai_providers;
DROP TABLE ai_providers;

CREATE TABLE ai_usage_nueva (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  connection TEXT NOT NULL DEFAULT '',
  purpose TEXT NOT NULL CHECK (purpose IN ('chat', 'resumen', 'adjuntos', 'memoria', 'dictado')),
  calls INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day, provider, model, connection, purpose));
INSERT INTO ai_usage_nueva (user_id, day, provider, model, connection, purpose, calls, input_tokens, output_tokens)
SELECT user_id, day, provider, model, COALESCE((SELECT id FROM ai_connections c WHERE c.id = u.provider), ''), purpose, calls, input_tokens, output_tokens FROM ai_usage u;
DROP TABLE ai_usage;
ALTER TABLE ai_usage_nueva RENAME TO ai_usage;
CREATE INDEX ai_usage_day ON ai_usage (day);
