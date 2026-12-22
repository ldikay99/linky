-- El líder lo elige cada persona (Mensajes o el chat). Lo que un admin había puesto en leader_id y team_tag ya no se usa:
-- la etiqueta de un líder sale de su nombre y de las etiquetas del área.
ALTER TABLE users ADD COLUMN chosen_leader_id TEXT REFERENCES users(id) ON DELETE SET NULL;
