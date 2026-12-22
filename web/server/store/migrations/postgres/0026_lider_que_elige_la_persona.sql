-- El líder lo elige cada persona (Mensajes o el chat). Lo que ese líder comparte con su equipo (hojas, plantillas, el espacio de Chat)
-- le llega cuando él confirma que es de su equipo. A quien un admin ya se lo había puesto le queda, confirmado. leader_id y team_tag ya
-- no se usan: la etiqueta de un líder sale de su nombre y de las etiquetas del área.
ALTER TABLE users ADD COLUMN chosen_leader_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN leader_confirmed boolean NOT NULL DEFAULT false;
UPDATE users SET chosen_leader_id = leader_id, leader_confirmed = true WHERE role = 'usuario' AND leader_id IS NOT NULL;
