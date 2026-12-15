-- 0012 · Un solo rol por cuenta: owner, admin, lider o usuario. Reemplaza el par rol de plataforma (owner, admin, member)
-- y rol de área (usuario, scrum, lider): admin y owner quedan igual; de los demás, scrum y lider pasan a lider y el resto
-- a usuario. La persona a cargo y la etiqueta de Azure no cambian.
ALTER TABLE users ADD COLUMN rol TEXT NOT NULL DEFAULT 'usuario' CHECK (rol IN ('owner', 'admin', 'lider', 'usuario'));
UPDATE users SET rol = CASE WHEN role IN ('owner', 'admin') THEN role WHEN area_role IN ('scrum', 'lider') THEN 'lider' ELSE 'usuario' END;
ALTER TABLE users DROP COLUMN area_role;
ALTER TABLE users DROP COLUMN role;
ALTER TABLE users RENAME COLUMN rol TO role;
