-- 0010 · Proveedores de IA que conecta el administrador, qué usa cada tarea y consumo de tokens por persona.
-- ai_providers: la llave va cifrada (AES-GCM con la clave de la plataforma); en claro solo su comienzo enmascarado,
-- la región, el modelo elegido, los modelos que ofreció y el resultado de la última prueba.
-- ai_settings: una sola fila con qué proveedor hace cada tarea (JSON).
-- ai_usage: llamadas y tokens por persona, día, proveedor, modelo y uso; sin contenido. Sin Row Level Security, como
-- la auditoría: no guarda nada de la persona y solo el admin lo consulta (resumen por persona en el panel).
CREATE TABLE ai_providers (
  provider      text PRIMARY KEY CHECK (provider IN ('openai', 'anthropic', 'gemini', 'vertex', 'deepseek')),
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

CREATE TABLE ai_settings (
  id          integer PRIMARY KEY CHECK (id = 1),
  settings    jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid
);

CREATE TABLE ai_usage (
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  day            text NOT NULL CHECK (day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  provider       text NOT NULL,
  model          text NOT NULL,
  purpose        text NOT NULL CHECK (purpose IN ('chat', 'resumen', 'adjuntos', 'memoria', 'dictado')),
  calls          integer NOT NULL DEFAULT 0,
  input_tokens   bigint NOT NULL DEFAULT 0,
  output_tokens  bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day, provider, model, purpose)
);
CREATE INDEX ai_usage_day ON ai_usage (day);
