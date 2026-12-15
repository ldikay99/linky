-- 0011 · Modo de permiso de cada persona: 'normal' (pide permiso para borrar y para lo que tenga riesgo) o 'total'
-- (solo para borrar). Lo elige la persona en la web; no cambia lo que su rol puede hacer.
ALTER TABLE users ADD COLUMN permission_mode text NOT NULL DEFAULT 'normal' CHECK (permission_mode IN ('normal', 'total'));
