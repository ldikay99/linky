-- De los tokens de entrada, los que el proveedor reutilizó de su caché: cuestan una fracción y así cuentan en el tope diario.
ALTER TABLE ai_usage ADD COLUMN cached_tokens INTEGER NOT NULL DEFAULT 0;
