-- 0018 · Auditoría de secretos: el nombre lógico github.token (acceso de una cuenta de GitHub, por «Conectar con GitHub» o token)
-- entra en la lista fija de secret_access.secret.
ALTER TABLE secret_access DROP CONSTRAINT secret_access_secret_check;
ALTER TABLE secret_access ADD CONSTRAINT secret_access_secret_check
  CHECK (secret ~ '^(azure\.pat|azure\.web-session|ripor\.session|google\.calendar-ical|google\.account|google\.chat-webhook|github\.token|web\.master-key|web\.vault-key|ai\.api-key|database\.password|other)(:[a-z0-9._-]{1,80})?$');
