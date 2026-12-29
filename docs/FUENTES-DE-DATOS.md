# Fuentes de datos

Lo que Linky lee y escribe de cada servicio, cómo se conecta y qué guarda. La clasificación y protección de cada dato
está en [DATOS-SENSIBLES.md](DATOS-SENSIBLES.md). `<datos>` es el directorio de Linky de la persona (`~/.linky` por
defecto).

## Resumen

| Fuente | Conexión | Lee | Escribe | Obligatoria |
|---|---|---|---|---|
| Azure DevOps | API REST con PAT | HU, Tasks, campos, estados, horas, PRs, comentarios | Tasks, HU, horas, estados, comentarios, imágenes | Sí |
| Ripor | Formulario de horas por HTTP con la sesión de Ripor | Catálogo y reportes | Reporte diario | Sí |
| Google Calendar | Exportación del calendario con la sesión de Google del navegador de Linky | Eventos del día | — | Sí |
| Google Drive | Sesión de Google del navegador de Linky | Adjuntos de las reuniones | — | No |
| Gmail | Gmail web con la sesión de Google, solo lectura | Correos del día; correos de Azure sobre el PAT | — | No |
| Google Chat | Chat web con la sesión de Google; en el servidor, el enlace entrante del espacio | Mensajes del chat de reporte (no con el enlace) | Inicio y cierre de jornada | No |
| Hojas de cálculo de Google | Puente de Linky (Apps Script), solo en la web | Las hojas que la persona vincula o le comparten | Celdas aprobadas | No |
| Git y Azure Repos | `git` sobre repositorios locales y API de Azure para PRs | Commits y PRs del día | — | Solo si la persona desarrolla |
| GitHub | API de GitHub (o GitHub Enterprise), solo lectura, con el acceso de cada cuenta de la persona | Commits y PR del día, sus correos verificados | — | Solo si la persona desarrolla y la conecta |
| Proveedor de IA (web) | API de los proveedores que conecta el admin (o el de las variables de entorno) | — | Conversación, adjuntos y resultados de herramientas | No (sin proveedores, acciones directas) |

## Azure DevOps

- **Conexión:** `https://dev.azure.com/<organización>` o `https://<organización>.visualstudio.com` con el PAT
  (autenticación Basic). Alternativa: la cookie de la sesión web (`azure login`). Una o varias organizaciones; una es
  la principal.
- **Lee:** work items (HU y Tasks), campos y valores permitidos del proceso, estados, iteraciones, horas estimadas y
  completadas, comentarios, PRs creados o cerrados por la persona.
- **Informe de horas:** `report hours` lee las iteraciones del proyecto, las Tasks de la persona en el sprint y el
  historial de cambios de cada una para sumar las horas completadas por día. Solo lectura.
- **Escribe:** crea y actualiza Tasks (y HU si su política lo permite), horas, estados, comentarios con mención e
  imágenes como adjuntos. Envía work items a la papelera.
- **Credenciales:** servicio `linky-azure-devops`, cuenta `pat:<organización>` (y `pat` sin organización); cookie en
  `linky-azure-web:<organización>`. `LINKY_AZURE_PAT` tiene prioridad si está definida.
- **Guarda:** `azure-orgs.json` (organizaciones, principal y vencimiento del PAT), `azure-style.json` (formato aprobado
  de HU y Tasks), `idempotency.json` (operaciones de escritura).
- **Vencimiento del PAT:** se lee del correo que Azure envía al crearlo ([RECORDATORIO-PAT.md](RECORDATORIO-PAT.md)).

## Ripor

- **Conexión:** formulario de horas (`ripor.co/u/horas`) por HTTP con las cookies de la sesión
  ([REFERENCIA-RIPOR.md](REFERENCIA-RIPOR.md)). La sesión se abre con la cuenta de Google en el navegador de Linky, se
  entrega con el botón de **Conectores → Ripor** en la web, se pega con `ripor login --paste` o llega por `LINKY_RIPOR_COOKIE`.
- **Lee:** catálogo (proyectos de área, tareas, transportes) y los reportes del mes.
- **Escribe:** crea, edita y borra el reporte de un día, con horas, descripción, evidencia y transporte.
- **Credencial:** servicio `linky-ripor`.
- **Guarda:** `ripor-profile.json` (configuración), `ripor-setup-answers.json` (respuestas de `ripor catalog`),
  `ripor-journal.json` (operaciones, para reconciliar sin duplicar).

## Google Calendar y Drive

- **Conexión con «Continuar con Google»:** la API de Calendar con el permiso `calendar.events.readonly` de la persona; no
  usa el navegador. También lee Gmail (`gmail.readonly`).
- **Conexión con el [Puente de Linky](PUENTE-DE-GOOGLE.md):** un Apps Script que corre como la persona lleva sus eventos a la web
  cada pocos minutos, sin la descripción (solo los enlaces que trae). Se usa si no hay «Continuar con Google».
- **Conexión con el navegador o la dirección iCal:** exportación oficial del calendario (ICS en ZIP) con la sesión de Google del navegador de Linky, sin
  ventana; el ZIP se lee en memoria. Si la exportación no llega, la vista del día de Calendar (hora, título y
  respuesta; sin adjuntos, Meet ni enlaces). Sin navegador o sin sesión de Google, la dirección secreta en formato
  iCal que conectó la persona (`calendar connect`; en la web, **Conectores → Google**): un GET por HTTPS a
  `calendar.google.com`, sin redirecciones, con tiempo y tamaño máximos; trae su calendario principal y los festivos
  salen del calendario de Colombia.
- **Varias cuentas:** además de la principal, la persona puede conectar otras, de solo lectura: con su propia ventana y perfil
  (`google login --account <correo>`), con «Continuar con Google» o solo el calendario por su dirección iCal (`calendar connect --extra`). Cada
  lectura une las de todas y dice de qué cuenta viene cada reunión (`cuentas`). La misma reunión en dos calendarios sale una vez:
  se reconoce por el identificador del evento y su hora de inicio; si la vista del día no trae el identificador, por título, inicio y fin. Si
  una adicional no se pudo leer, el día sale con las demás y dice cuál faltó; si falla la principal, falla como siempre. Los festivos
  salen de la principal, y los adjuntos de Drive solo se bajan con ella. El puente trae únicamente la cuenta con la que la persona entra a Linky.
- **Credencial:** el permiso de la cuenta, en el servicio `linky-google-oauth`; la dirección iCal, en
  `linky-google-calendar`. Los de una cuenta adicional van en el mismo servicio con su correo al final (`token:<correo>`, `ical:<correo>`).
- **Lee:** de los eventos del día, título, horario, recurrencia, respuesta de la persona, organizador, número de
  asistentes, enlace de Meet, adjuntos de Drive y enlaces de la descripción; festivos si la persona tiene ese
  calendario.
- **Descarga** (`calendar download`): adjuntos de Drive de las reuniones a `<datos>/evidence/<fecha>/` (Docs como PDF,
  fotos, chat como texto; grabaciones solo con `--videos`).
- **Guarda:** `calendar.json`, la clasificación que hizo la persona de cada título (reunión de trabajo o evento
  general).

## Gmail

- **Conexión:** Gmail web con la misma sesión de Google, sin ventana. Solo lectura. De las cuentas adicionales también, salvo las conectadas
  solo con su dirección iCal; cada correo dice de cuál es (`cuenta`).
- **Lee:** correos del día (enviados por defecto; recibidos o todos si se pide): hora, asunto, personas, fragmento y
  enlace al hilo. De los correos de Azure sobre el PAT lee el cuerpo para sacar la fecha de vencimiento.
- **Con el puente:** asunto, remitente o destinatarios, hora e id; nunca el cuerpo, el fragmento ni los adjuntos.
- **Guarda:** con el puente, lo leído queda cifrado en la base de la web por 7 días; sin él, nada.

## Hojas de cálculo

- **Conexión:** el puente, con el permiso de Google de cada persona.
- **Lee:** pestañas, encabezados y las filas que le corresponden a la persona. De un Excel (.xlsx) en Drive, el archivo vinculado
  completo, que se abre en el servidor; a la persona y al asistente solo llegan sus filas.
- **Escribe:** las celdas aprobadas, con antes y después, y las puede deshacer. Nunca pestañas ni formatos. Un Excel en Drive, como
  versión nueva del mismo archivo, comprobada celda por celda después de subirla.
- **Guarda:** el enlace, las pestañas, con quién se comparte y los cambios de los últimos 30 días, cifrados en la base.

## Google Chat

- **Conexión:** Chat web con la sesión de Google; en el servidor, el enlace entrante del espacio (solo envía, con el nombre de la
  persona). Solo para las áreas que reportan inicio y cierre de jornada.
- **Lee y escribe:** el chat de reporte elegido por la persona, u otra conversación indicada con `--to`.
- **Guarda:** `chat.json` (chat elegido, plantillas, ejemplos de mensajes propios), `chat-sent.json` (hash, estado y destino
  de cada envío, para no repetir; el texto solo mientras está incierto, para `chat reconcile`).

## Git y Azure Repos

- **Conexión:** `git` sobre los repositorios locales registrados. Los PRs, por la API de Azure con el mismo PAT. Las
  URLs de los remotos se limpian de credenciales incrustadas.
- **Lee:** commits del día de los correos de la persona y PRs creados o cerrados ese día.
- **Guarda:** `dev.json` (rutas de los repositorios y correos de autor).

## GitHub

- **Conexión:** «Conectar con GitHub» (acceso por dispositivo de la aplicación OAuth de Linky, sin secreto) pide
  `repo read:org read:user user:email`: ve todo lo de la cuenta, público y privado, suyo, de otras personas y de sus
  organizaciones. Con un token, lo que ese token permita; lo que no alcanza se dice en el estado del conector.
- **Solo lee:** nunca crea, cambia ni borra nada en GitHub. El cliente bloquea antes de enviar todo lo que no sea GET o HEAD
  a la API, salvo los dos POST del acceso por dispositivo; en GraphQL, solo consultas.
- **Lee:** la cuenta, sus correos verificados, la búsqueda de commits por su login y por los correos que ella agregue, sus
  eventos de push y los PR que abrió, revisó o fusionó, sin topes propios. Respeta los límites de la API (espera y reintenta
  con sus encabezados) y repite consultas con ETag, que no gastan cuota.
- **Guarda:** `github.json` (cuentas, correos y vencimiento, sin tokens) y `cache/github/` (lo leído de cada día: 5
  minutos si es hoy, 24 horas si no; y las respuestas con su ETag). El acceso va en el llavero o la bóveda cifrada.

## Proveedor de IA (web)

- **Conexión:** API de los proveedores que conecta el admin en el panel (OpenAI, Anthropic, Gemini, Vertex, DeepSeek)
  o, sin ninguno, el de las variables de entorno. Cada tarea va al que la hace mejor: conversación al principal (y al
  siguiente si falla), imágenes y PDF a uno con visión, vectores de la memoria y dictado a uno que los tenga.
- **Recibe:** los mensajes de la conversación, los adjuntos que la persona envía, los resultados de las herramientas
  del turno, los textos de la memoria (vectores) y el audio del dictado en el servidor.
- **Guarda en Linky:** el historial cifrado de la conversación y el consumo por persona (llamadas y tokens, sin contenido).

## Datos propios de Linky

| Dónde | Qué |
|---|---|
| `<datos>` (fuera del repositorio) | `profile.json`, los archivos de cada fuente, previews (`last-*.json`), borradores (`drafts/`), perfiles del navegador (`browser-profiles/`), registro de accesos a secretos (`secrets/access-log.jsonl`) |
| Llavero del sistema o bóveda cifrada (`<datos>/secrets/vault.json`) | PATs y cookies de Azure y Ripor; en el llavero, también la clave maestra de la web |
| Base de la web (SQLite en `LINKY_WEB_DATA_DIR`, o PostgreSQL) | Personas, sesiones, conversaciones, adjuntos, memoria, aprobaciones, auditoría ([MODELO-DE-DATOS.md](MODELO-DE-DATOS.md)) |
| Carpeta de adjuntos de la web | Archivos cifrados uno a uno |
