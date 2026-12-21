-- 0025 · «Puedo crear HU» por proyecto de Azure: la lista (JSON) de proyectos donde la persona crea, clona y refina sus HU
-- sin pasar por el líder. Cada uno activo (Azure lo permitió al comprobarlo) o pendiente de comprobar (lo activó su líder o
-- un admin y la persona aún no conecta Azure). Sin secretos: organización, proyecto, estado, quién y cuándo.
ALTER TABLE users ADD COLUMN hu_projects text NOT NULL DEFAULT '[]' CHECK (length(hu_projects) <= 20000);
