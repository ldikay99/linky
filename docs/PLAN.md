# Lo que falta

> Para quien planea el trabajo. Responde: qué falta por hacer y cómo debe quedar.

Lo que el código no hace todavía. El alcance de la versión del área está en [ALCANCE.md](ALCANCE.md); los roles y la
aprobación de hoy, en [ROLES-Y-PERMISOS.md](ROLES-Y-PERMISOS.md). Al terminar cada punto se actualiza el documento que
lo describe y se quita de aquí.

## Roles de área y cuentas

Hoy solo hay roles de plataforma (`owner`, `admin`, `member` en `web/shared/roles.ts`). Quién crea las HU lo elige la
propia persona en el onboarding (`huCreation`) y la IA decide `allow_hu_create`.

- [ ] Rol de área por persona, que solo asigna el administrador:
  - **Usuario**: no crea HU. Crea y trabaja sus Tasks bajo HU existentes; el asistente lo ayuda a analizar y generar
    lo que necesite para ellas.
  - **Scrum**: crea y cierra las HU y Tasks de su equipo, y tiene sus propias HU y Tasks.
  - **Líder**: tiene sus propias HU y Tasks, cierra las de su equipo y consulta toda la información de su equipo. Su
    equipo son las personas que lo etiquetan en su trabajo; solo se trae la información de ellas.
- [ ] El servidor hace cumplir el rol: cada rol recibe solo sus herramientas (`buildToolSet`), `allow_hu_create` sale
  del rol y no del modelo, y `runApproved` lo revisa otra vez antes de escribir. `huCreation` deja de ser editable por
  la persona.
- [ ] Toda escritura en Azure (actualizar, cambiar de estado, borrar) revisa que el item esté asignado a la persona o
  a alguien de su equipo si es scrum o líder. Hoy solo lo limita el PAT (`agent/lib/azure/tasks.ts`, `recycle.ts`,
  `targetBatch.ts`, `apply/apply.ts`).
- [ ] Qué ve cada rol, en una tabla en ROLES-Y-PERMISOS.md, con pruebas de que nadie ve ni toca lo de otra persona por
  la dirección ni por la API.
- [ ] Las cuentas las crea el administrador y se entra con usuario y contraseña. Sin enlaces de invitación ni enlaces
  mágicos.

## Modos de permiso

- [ ] Cada persona elige su modo:
  - **Acceso total**: solo pide permiso para borrar.
  - **Normal**: pide permiso para borrar y para lo que tenga riesgo, sin preguntar a cada paso.
- [ ] El permiso aparece en el chat con Permitir o No permitir. Si la persona escribe otra cosa, el asistente sigue con
  lo demás y le recuerda el permiso pendiente; si lo niega o pide un cambio, ajusta lo que hará y pide el permiso nuevo.

## Chat

- [ ] Con la barra lateral abierta o cerrada el contenido del chat se corre a la derecha. `.thread` es un grid sin
  columnas definidas (`grid-template-columns: minmax(0, 1fr)`; `min-width: 0` en `.msg--user` y `.msg__atts`) y la
  barra anima `width`, lo que redibuja el chat en cada cuadro. Comprobar con la versión publicada reconstruida.
- [ ] Los trabajos no dependen de la pestaña: hoy `routes.ts` aborta el turno al cerrarse la conexión y `useChat.open()`
  lo aborta al cambiar de chat. El turno corre en el servidor, guarda sus eventos y la web se vuelve a enganchar al
  recargar o volver al chat; solo se detiene con Detener. La barra lateral marca los chats que están trabajando.
- [ ] Cada persona puede tener todos los chats que quiera y hasta 3 trabajando a la vez.
- [ ] Cada chat tiene su propia dirección (`/chat/<id>`); la de otra persona responde «no encontrado».
- [ ] Cada token re-renderiza toda la app (`useChat` vive en `Workspace`, y `onDecide`, `onOpenFile` y `onAction` se
  pasan como funciones nuevas que anulan el `memo` de `Message`); el desplazamiento suave corre en cada trozo.
- [ ] Un mensaje enviado mientras el chat trabaja se ignora sin avisar (`useChat.send`).

## Conectores

- [ ] Cada conector se valida al guardarlo y muestra cuenta, vencimiento, última revisión y un error claro, con
  refrescar y desconectar en todos.
- [ ] Azure se ve desconectado estando conectado cuando `doctor` tarda o falla (`mapDoctor([])`); `azure/orgs` se traga
  sus errores y `unreadable` no se muestra.
- [ ] Ripor y Calendar salen activos sin validar la sesión ni la dirección; Google Chat no se puede desconectar; Gmail
  no tiene estado propio; Repositorios siempre dice «Opcional» porque `doctor` no tiene revisión `dev`.

## Onboarding

- [ ] Una cosa a la vez, en lenguaje simple y retomable, en vez del formulario de 13 campos.
- [ ] Deducir en vez de preguntar: nombre, correo, proyecto, HU y etiquetas desde Azure; proyecto de área, tarea y
  transporte desde el último día reportado en Ripor; zona horaria del navegador; reuniones de varias semanas. El rol
  no se pregunta: lo asigna el administrador.

## Archivos y documentos

- [ ] Recibir cualquier archivo suelto: todas las imágenes (incluidas HEIC, HEIF, AVIF, TIFF y RAW de iPhone y Apple)
  convertidas a lo que la IA y Azure leen; Word, Excel y PowerPoint nuevos y antiguos, OpenDocument, RTF, Pages,
  Numbers y Keynote; texto, CSV, JSON, Markdown, código y correos; audio y video. Si el modelo no lee un formato, se
  usan las herramientas propias de lectura.
- [ ] Los comprimidos (zip, rar, 7z, gz, tar y similares) se rechazan con un mensaje claro.
- [ ] Cada foto de evidencia queda ligada a la Task o HU elegida, a la vista y editable antes de aprobar; hoy lo decide
  el modelo. Las copias descifradas en `scratch/evidence` se borran al terminar.
- [ ] Generar Word, Excel, PowerPoint, PDF, CSV y Markdown con tablas y gráficas, con vista previa y descarga en el
  chat.

## Tareas programadas

- [ ] Recordatorios y acciones en un día y hora: pasar una o muchas Tasks o HU a otro estado o entregarlas. Entiende
  HU, Tasks, sprint y estados, y solo toca los items de la persona o de su equipo según su rol.
- [ ] Un panel al lado para verlas, editarlas y borrarlas a mano; el asistente también las crea, edita y borra desde el
  chat.
- [ ] Antes de ejecutar revisa que nada haya cambiado y pide permiso según el modo de la persona.

## Proveedores de IA

- [ ] El administrador conecta uno o varios proveedores, guarda sus llaves cifradas, las prueba y elige los modelos
  sin reiniciar (hoy es una variable de entorno leída al arrancar). Ninguna otra persona lo ve ni lo cambia.
- [ ] En cada caso se usa la capacidad propia del proveedor que mejor sirva (leer imágenes y documentos, vectores,
  transcribir audio) y, si no la tiene o falla, las herramientas internas.
- [ ] Saldo cuando el proveedor lo permite y consumo de tokens por persona (hoy `result.usage` se descarta).

## Velocidad, tokens y memoria

- [ ] Cada herramienta lanza un proceso `tsx` nuevo (`agent/lib/mcp/server.ts`): correrlas dentro del servidor y las
  consultas independientes en paralelo.
- [ ] Cada mensaje manda las 61 herramientas y unos 44 KB de reglas y skills: buscarlas por vectores según lo que pide
  la persona, con las reglas estrictas de la plataforma siempre presentes.
- [ ] Preferencias que se guardan, actualizan y borran mientras se conversa. Si la persona pregunta algo de otro de sus
  chats, el asistente le dice en cuál está o lo trae al chat actual, sin mezclar nunca información de otra persona.
- [ ] Respuestas útiles desde el primer mensaje: un saludo no corre herramientas, y si encuentra un problema propone el
  arreglo.
