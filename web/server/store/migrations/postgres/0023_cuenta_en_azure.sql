-- 0023 · La cuenta en Azure de cada persona (correo o usuario), cuando no es la misma con que entra a Linky: la vincula el
-- admin en Personas y sirve para asignarle lo que su líder crea por ella y para contarla en el equipo de su líder.
ALTER TABLE users ADD COLUMN azure_account text CHECK (azure_account IS NULL OR length(azure_account) <= 200);
