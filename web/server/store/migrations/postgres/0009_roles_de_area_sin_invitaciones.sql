-- 0009 · Rol de área (usuario, scrum, líder) que asigna el admin, la persona a cargo de cada cuenta y la etiqueta de
-- Azure de cada scrum o líder. Las cuentas las crea el admin con una contraseña inicial que la persona cambia al
-- entrar: sin enlaces de invitación.
ALTER TABLE users ADD COLUMN area_role text NOT NULL DEFAULT 'usuario' CHECK (area_role IN ('usuario', 'scrum', 'lider'));
ALTER TABLE users ADD COLUMN leader_id uuid REFERENCES users (id) ON DELETE SET NULL;
ALTER TABLE users ADD CONSTRAINT users_leader_not_self CHECK (leader_id <> id);
ALTER TABLE users ADD COLUMN team_tag text CHECK (team_tag IS NULL OR length(team_tag) <= 100);
ALTER TABLE users ADD COLUMN must_change_password boolean NOT NULL DEFAULT false;
CREATE INDEX users_leader ON users (leader_id);
DROP TABLE IF EXISTS invites;
