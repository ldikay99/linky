-- 0021 · Las páginas (.html) se guardan con su tipo (text/html) y su clase propia, html: el visor las muestra como página en su
-- marco aislado y la dirección del archivo las sigue entregando como texto. Las ya guardadas como texto se siguen viendo igual.
ALTER TABLE files DROP CONSTRAINT files_kind_check;
ALTER TABLE files ADD CONSTRAINT files_kind_check CHECK (kind IN ('image', 'pdf', 'word', 'sheet', 'slides', 'text', 'html', 'email', 'audio', 'video', 'doc'));
