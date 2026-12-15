-- 0012 · Un solo rol por cuenta: owner, admin, lider o usuario. Reemplaza el par rol de plataforma (owner, admin, member)
-- y rol de área (usuario, scrum, lider): admin y owner quedan igual; de los demás, scrum y lider pasan a lider y el resto
-- a usuario. La persona a cargo y la etiqueta de Azure no cambian.
ALTER TABLE users DROP CONSTRAINT users_role_check;
UPDATE users SET role = CASE WHEN area_role IN ('scrum', 'lider') THEN 'lider' ELSE 'usuario' END WHERE role NOT IN ('owner', 'admin');
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('owner', 'admin', 'lider', 'usuario'));
ALTER TABLE users DROP COLUMN area_role;
