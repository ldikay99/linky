-- 0019 · Varias conexiones de IA por proveedor.
-- ai_connections reemplaza a ai_providers (una llave por proveedor): cada conexión tiene su id, su nombre, su orden
-- (la primera es la principal; las demás, de respaldo en ese orden), su llave cifrada, su modelo y su última prueba.
-- La llave de cada proveedor pasa tal cual como su primera conexión: su id es el nombre del proveedor y su AAD
-- (ai-provider:<id>) no cambia, así que el mismo cifrado abre sin volver a cifrar. Las nuevas llevan un id propio.
-- ai_usage suma la conexión que respondió (las filas anteriores quedan con la conexión de su proveedor).
-- Sin Row Level Security, como ai_providers: son datos de la plataforma y solo el admin los consulta.
CREATE TABLE ai_connections (
  id            text PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 80),
  provider      text NOT NULL CHECK (provider IN ('openai', 'anthropic', 'gemini', 'vertex', 'deepseek')),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  position      integer NOT NULL DEFAULT 0,
  secret        bytea NOT NULL,
  key_hint      text NOT NULL,
  location      text,
  model         text NOT NULL,
  models        jsonb NOT NULL DEFAULT '[]'::jsonb,
  test_ok       boolean,
  test_at       timestamptz,
  test_message  text,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid
);
CREATE INDEX ai_connections_orden ON ai_connections (position);

INSERT INTO ai_connections (id, provider, name, position, secret, key_hint, location, model, models, test_ok, test_at, test_message, updated_at, updated_by)
SELECT provider, provider,
  CASE provider WHEN 'openai' THEN 'OpenAI' WHEN 'anthropic' THEN 'Anthropic (Claude)' WHEN 'gemini' THEN 'Gemini' WHEN 'vertex' THEN 'Vertex AI (Google Cloud)' ELSE 'DeepSeek' END,
  row_number() OVER (ORDER BY CASE WHEN provider = (SELECT settings->>'chat' FROM ai_settings WHERE id = 1) THEN 0 ELSE 1 END, provider) - 1,
  secret, key_hint, location, model, models, test_ok, test_at, test_message, updated_at, updated_by
FROM ai_providers;
DROP TABLE ai_providers;

ALTER TABLE ai_usage ADD COLUMN connection text NOT NULL DEFAULT '';
UPDATE ai_usage u SET connection = c.id FROM ai_connections c WHERE c.id = u.provider;
ALTER TABLE ai_usage DROP CONSTRAINT ai_usage_pkey;
ALTER TABLE ai_usage ADD PRIMARY KEY (user_id, day, provider, model, connection, purpose);
