-- 0022 · Automatizaciones por pasos (Cuando → Si → Entonces). El contenido va cifrado, así que el cambio de forma lo hace
-- Linky al arrancar: lee cada automatización y plantilla del modelo anterior («cuándo» + una sola acción), la pasa a pasos
-- y la vuelve a cifrar con la clave de su dueña. `modelo` dice en cuál está cada fila: 1 el anterior, 2 el de pasos.
ALTER TABLE automations ADD COLUMN modelo smallint NOT NULL DEFAULT 1;
ALTER TABLE automation_templates ADD COLUMN modelo smallint NOT NULL DEFAULT 1;
ALTER TABLE automation_template_shares ADD COLUMN modelo smallint NOT NULL DEFAULT 1;
