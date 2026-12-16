# Lo que falta

> Para quien planea el trabajo. Responde: qué falta por hacer y cómo debe quedar.

Lo que el código no hace todavía. El alcance de la versión del área está en [ALCANCE.md](ALCANCE.md); los roles y la
aprobación de hoy, en [ROLES-Y-PERMISOS.md](ROLES-Y-PERMISOS.md). Al terminar cada punto se actualiza el documento que
lo describe y se quita de aquí.

## Archivos y documentos

- [ ] Adjuntar a una Task un documento que no es imagen (Word, Excel, PowerPoint, PDF): hoy las Tasks reciben solo imágenes.

## Proveedores de IA

- [ ] Plan B interno más completo para adjuntos cuando ningún proveedor conectado tiene visión: texto de los PDF y
  lectura de imágenes (OCR) en el servidor (hoy: Word, Excel, PowerPoint, OpenDocument, RTF, correos y texto).
- [ ] Si el dictado del servidor falla con todos los proveedores, la interfaz sigue con el del navegador sin cortar.

## Velocidad, tokens y memoria

- [ ] Calendar con la sesión del navegador abre Chrome en cada consulta del día (3 a 5 s): guardar el día leído unos minutos.
- [ ] Cada mensaje manda las 61 herramientas y unos 44 KB de reglas y skills: buscarlas por vectores según lo que pide
  la persona, con las reglas estrictas de la plataforma siempre presentes.
- [ ] Preferencias que se guardan, actualizan y borran mientras se conversa. Si la persona pregunta algo de otro de sus
  chats, el asistente le dice en cuál está o lo trae al chat actual, sin mezclar nunca información de otra persona.
- [ ] Si el asistente encuentra un problema mientras responde, propone el arreglo.
