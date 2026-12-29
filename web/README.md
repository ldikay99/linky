# Linky web

<img src="../docs/assets/linky-mascota.svg" alt="Linky, la mascota de LinkTIC" width="96" align="right">

La interfaz web de Linky: un chat que usa las mismas herramientas y reglas del CLI y el MCP, con conectores cifrados,
adjuntos de cualquier formato con visor (imágenes, PDF, documentos, hojas, correos, audio y video; los comprimidos se rechazan), documentos de Word, Excel, PowerPoint, OpenDocument, PDF, texto, datos, código y borradores de correo con tablas y gráficas que el asistente arma, cambia de a una cosa y entrega con su vista previa, Ver y Descargar (lo que adjunta la persona también va en miniatura), dictado por voz, memoria por persona y aprobación de escrituras con
la tarjeta **Permitir / No permitir** y modos de permiso. La mascota de LinkTIC acompaña la bienvenida, el chat (mira hacia arriba mientras piensa) y los estados
vacíos (`client/src/ui/brand.tsx`; la misma figura en [docs/assets/linky-mascota.svg](../docs/assets/linky-mascota.svg)).
Arquitectura y flujo de una petición en [docs/ARQUITECTURA.md](../docs/ARQUITECTURA.md).

<table>
  <tr>
    <td width="50%"><img src="../docs/assets/web-bienvenida.png" alt="Bienvenida con la mascota de LinkTIC"><br><sub><b>Bienvenida.</b> Sugerencias, dictado y adjuntos; la barra lateral guarda las conversaciones.</sub></td>
    <td width="50%"><img src="../docs/assets/web-dia.png" alt="El asistente resume el día con linky_day"><br><sub><b>El día</b> (<code>linky_day</code>). Tasks de Azure, horas registradas, Ripor pendiente y fuentes que no cargaron.</sub></td>
  </tr>
  <tr>
    <td><img src="../docs/assets/web-aprobar-azure.png" alt="Tarjeta de aprobación de horas en Azure"><br><sub><b>Registrar horas en Azure</b> (<code>azure_hours_apply</code>). La tarjeta muestra el preview de <code>azure_hours</code>.</sub></td>
    <td><img src="../docs/assets/web-aprobar-ripor.png" alt="Tarjeta de aprobación del reporte de Ripor"><br><sub><b>Registrar en Ripor</b> (<code>ripor_apply</code>). Fecha, horas frente a la jornada, notas, evidencia, proyecto, tarea y transporte.</sub></td>
  </tr>
  <tr>
    <td><img src="../docs/assets/web-ripor-aprobado.png" alt="Reporte de Ripor aprobado y aplicado"><br><sub><b>Aprobado y aplicado.</b> El resultado queda en la tarjeta; una segunda aprobación no escribe dos veces.</sub></td>
    <td><img src="../docs/assets/web-conectores.png" alt="Panel de conectores"><br><sub><b>Conectores.</b> Azure con PAT cifrado y el estado de cada servicio con su arreglo.</sub></td>
  </tr>
  <tr>
    <td><img src="../docs/assets/web-informe-horas.png" alt="Informe de horas de una persona"><br><sub><b>Informe de horas.</b> Azure, Ripor y jornada por día del sprint; los descuadres, resaltados.</sub></td>
    <td><img src="../docs/assets/web-informe-area.png" alt="Informe de horas del área"><br><sub><b>Informe del área</b> (admin). Persona × día con totales y exportación a CSV.</sub></td>
  </tr>
</table>

<sub>Capturas en modo <code>multi</code> con una persona de prueba, Azure DevOps y Ripor simulados.</sub>

**Contenido:** [Modos](#modos) · [Herramientas y aprobaciones](#herramientas-y-aprobaciones) ·
[Informe de horas](#informe-de-horas) · [Revisión Azure](#revisión-azure) · [Contexto y memoria](#contexto-y-memoria) · [Dictado](#dictado) · [En el equipo](#en-el-equipo-de-la-persona) ·
[Docker](#docker) · [Servidor del área](#servidor-del-área) · [Cuentas y acceso](#cuentas-y-acceso) ·
[Mensajes y automatizaciones](#mensajes-automatizaciones-y-avisos) ·
[Base de datos](#base-de-datos) · [Respaldos y restauración](#respaldos-y-restauración) · [Variables de entorno](#variables-de-entorno)

| Capa | Tecnología |
| --- | --- |
| Servidor | Node 26, TypeScript, Fastify 5 (`server/`) |
| Cliente | React 19 y Vite, CSS propio (`client/`) |
| IA | AI SDK (`ai`) con OpenAI, Anthropic, Gemini, Vertex y DeepSeek, varios a la vez, conectados por el admin en el panel (o uno por variables de entorno) |
| Datos | Interfaz `Store`: SQLite (`node:sqlite`) sin `DATABASE_URL`, PostgreSQL 18 (`pg`) con ella ([modelo](../docs/MODELO-DE-DATOS.md)) |
| Cifrado | AES-256-GCM con claves por persona y propósito derivadas de la clave maestra (HKDF) |
| Secretos de Linky | El servicio del núcleo (`agent/lib/security/secretStore.ts`): llavero del sistema o bóveda cifrada por persona |

## Modos

| Modo | `LINKY_WEB_TENANCY` | Acceso | Espacio de Linky |
| --- | --- | --- | --- |
| `multi` (por defecto) | `multi` | Correo y contraseña. Roles `owner`, `admin`, `lider` y `usuario` | Owner en el equipo de la persona: su `~/.linky`, lo conectado en el CLI aparece conectado. Las demás cuentas, `users/<id>/linky` en `LINKY_WEB_DATA_DIR`, con bóveda cifrada por persona |
| `single` | `single` | Entrada directa como owner, sin contraseña | Solo para pruebas y usos sin pantalla: el `~/.linky` y el llavero de owner |

El acceso de cada cuenta se describe en [Cuentas y acceso](#cuentas-y-acceso).

En un servidor no hay ventana de inicio de sesión (se abriría en el servidor). En **Conectores** la persona pega cada
credencial, que queda cifrada en su bóveda y no se vuelve a mostrar:

| Servicio | Qué se pega |
| --- | --- |
| Azure DevOps | Su PAT: la organización del área ya viene puesta (`LINKY_AZURE_ORG` o la principal del owner o de un admin) y se cambia si usa otra. |
| Ripor | Nada: **Conectar Ripor** crea un botón de un solo uso que se pulsa en ripor.co. Alternativa: una petición copiada como cURL |
| Google | Nada: **Conectar Google** por el [puente](../docs/PUENTE-DE-GOOGLE.md) (Calendar, Gmail y hojas de cálculo) o **Continuar con Google** si está [configurado](../docs/GUIA-DE-ADMINISTRACION.md#continuar-con-google), que tiene prioridad. Alternativa: la dirección secreta iCal (solo Calendar). Otras cuentas, de solo lectura: **Agregar otra cuenta de Google** |
| Google Chat | El enlace entrante (webhook) del espacio; el líder puede ponerlo para su equipo. Solo envía |

Con la web publicada, los comandos corren con `LINKY_NO_BROWSER=1`: ninguno abre un navegador.

**Editar lo conectado.** Cada conector admite, además de desconectar, reemplazar su credencial y refrescar su estado; los que
guardan varias cuentas (organizaciones de Azure, cuentas de GitHub) las listan con sus acciones (`AccountRow`: Cambiar · Hacer
principal · Desconectar) y siempre un botón para agregar otra. Cambiar el token de una organización es el mismo `POST
/api/connectors/azure` con la organización ya puesta: el CLI lo prueba con Azure antes de guardarlo, así que un token malo no
toca el anterior, y un token nuevo descarta el vencimiento del viejo. `POST /api/connectors/azure/primary` cambia la principal
sin el token (`azure use`; solo organizaciones ya conectadas) y queda auditado como `connector.azure.primary`. `PATCH
/api/admin/users/:id` también cambia `name` y `email` (el correo no se repite). Pendiente: GitHub no tiene cuenta principal
y el proveedor de IA principal se elige en el panel de IA, donde cada proveedor admite varias conexiones.

**Puente de Google.** `server/puente/` recibe las vueltas del Apps Script de cada persona (`POST /api/puente/*`). Esas rutas no
llevan sesión: cada una exige una llave por persona (se guarda su huella) o un código de un solo uso, con límite por dirección y
por persona. Si Google no alcanza al servidor, los mismos datos pasan por el navegador de la persona con su sesión
(`/api/connectors/google/puente/join` y `lap`, `client/src/state/googlePage.ts`). Lo leído queda cifrado en la base y llega a cada comando en un archivo cifrado que dura esa llamada.

**Ripor siempre conectado.** `server/puente/keepRipor.ts` usa la sesión de cada persona una vez al día para que no venza.

**Estado de los conectores.** `GET /api/connectors/:id` revisa uno solo (`doctor --only <id>`) y el panel lo muestra apenas
responde. Distingue lo que nunca se conectó, lo que venció y lo que no respondió: si una revisión falla, queda el último
estado conocido con el aviso. Una credencial se comprueba contra el servicio antes de guardarla.

**Perfil automático.** Una cuenta nueva entra directo al chat: no hay configuración inicial. Al conectar Azure, el servidor
corre `profile --deduce` por detrás (`later` en `linky/connectors.ts`) y al conectar Ripor, `ripor setup --auto`; conectar no los
espera. Si al usar algo aún no hay perfil, se arma en ese momento (`missing` en `work/azureWork.ts` y `ensureProfile` en el
núcleo): solo un token que falta o no funciona detiene. Cada tarjeta de **Conectores** muestra lo suyo y lo corrige
(`linky/profile.ts`, `client/src/features/connectors/Profile.tsx`):

| Ruta | Qué trae o cambia |
| --- | --- |
| `GET` y `PUT /api/connectors/azure/profile` | Proyecto, etiqueta, ocupación, contexto y horario. `PUT` recibe solo lo que cambia |
| `GET` y `POST /api/connectors/ripor/setup` | Proyecto de área, tarea y transporte |
| `GET` y `POST /api/connectors/google/meetings` | Qué eventos son reuniones de trabajo, de todas sus cuentas de Google; `notice` dice cuál no se pudo leer |

Lo que la persona pone a mano no se vuelve a cambiar. Quién es en Azure sale solo de su token (`azure.identity`): su nombre
se edita, su identidad no.

**Tiempo de cada llamada al CLI.** Su límite cubre todo: lo que espera a Google (a lo más la mitad), a un puesto libre (si no
lo consigue con la mitad del tiempo aún disponible, no empieza y lo dice) y el comando. La cola de cada persona (navegador,
escrituras de Ripor) espera a la tarea anterior hasta 5 minutos; después la nueva no corre y lo dice.

**Continuar con Google.** OAuth con PKCE: el estado y el verificador son de un solo uso y de esa persona, Google la devuelve
a la página principal con un código y la interfaz lo entrega con su sesión y su CSRF. El CLI lo cambia por el permiso y
lo guarda en su bóveda.

**Varias cuentas de Google.** La principal es la de Ripor, Google Chat, las hojas y todo lo que se escribe; `state` y `error` del conector son siempre los
suyos. Las adicionales son de solo lectura y van en `googleExtras`, cada una con su estado (`client/src/features/connectors/GoogleAccounts.tsx`).
Se conectan con `POST /api/connectors/google/extra/login` (la ventana, solo en el equipo de la persona), `…/extra/calendar` (dirección iCal) u
`…/oauth/start` con `extra: true` (respeta `LINKY_GOOGLE_DOMAIN`), y se quitan una por una con `…/extra/disconnect`.

## Herramientas y aprobaciones

El modelo usa las herramientas MCP de Linky (`agent/lib/mcp/tools.ts`) más las de la web (`server/linky/tools.ts`):

| Herramienta | Qué hace |
| --- | --- |
| `azure_day_preview`, `azure_day_apply` | Plan del día; reemplazan las del MCP para guardar el preview en el espacio de la persona |
| `azure_delete_confirm` | Envía a la papelera el work item mostrado con `azure_delete` (mismo id y su `snapshot`) |
| `permiso_retirar` | Retira un permiso pendiente que ya no aplica (no escribe nada) |
| `attachment_path` | Ruta de un adjunto de la conversación para usarlo como evidencia de una Task (foto, video o documento) |
| `memoria_guardar`, `memoria_borrar`, `memoria_buscar` | Memoria de la persona: guarda o cambia un recuerdo (`reemplaza`), lo olvida, y busca en recuerdos y en sus otros chats, también los archivos que quedaron en ellos |
| `otro_chat` | Trae lo que se habló en otro chat de la misma persona y sus archivos con su id (para leerlos o cambiarlos sin rehacerlos), y le muestra el enlace |
| `herramientas_buscar` | Pone a la vista otras herramientas y sus reglas. Cada mensaje lleva solo las que hacen falta ([cómo se eligen](../docs/ARQUITECTURA.md#herramientas-y-reglas-según-lo-que-se-pide)) |
| `hoja_consultar` | Filtra, agrupa, suma, cuenta, promedia, ordena y cruza sobre todas las filas de un Excel, CSV u OpenDocument adjunto; devuelve cuántas revisó. Ver [preguntar sobre una hoja](../docs/MANUAL-DE-USO.md#preguntar-sobre-una-hoja) |
| `archivo_leer` | Lee unas páginas de un PDF o documento largo, o busca un texto en todo él; las hojas escaneadas, con un proveedor que lea imágenes o, sin él, con OCR en el servidor. Ver [documentos largos](../docs/MANUAL-DE-USO.md#documentos-largos-escaneados-y-fotos) |
| `documento_crear`, `hoja_crear`, `presentacion_crear` | Un archivo nuevo de texto (Word, PDF, odt, txt, Markdown, html, rtf), de datos (Excel, ods, CSV, TSV, JSON, JSON por líneas, XML) o una presentación (PowerPoint, odp, PDF o un HTML que se acomoda a cada pantalla), con tablas y gráficas, como adjunto cifrado de la conversación; no escriben fuera de Linky, así que no piden permiso. Su aspecto: `tema` (claro, oscuro o vidrio: fondo oscuro en PDF y HTML) y `paleta`; los sinónimos razonables («glass», «modo oscuro», «azul») llegan a su campo y un campo sobrante inofensivo se quita con aviso. Ver [documentos](../docs/MANUAL-DE-USO.md#documentos) |
| `diagrama_crear` | De flujo, con carriles, de secuencia, entidad-relación, organigrama, línea de tiempo, Gantt, mapa mental o arquitectura, como imagen en el chat o dentro de un documento; con datos (categorías y series) sale como gráfica |
| `documento_cambiar`, `documento_leer` | Cambia solo lo pedido de uno creado aquí o subido (Word, Excel, PowerPoint, HTML, CSV y texto, sin tocar su diseño), lo pasa a otro formato o vuelve a una versión anterior (cada cambio es una versión); lee su esquema, sus versiones y el contenido de sus piezas |
| `archivo_crear` | Código, configuración, un registro o datos con su extensión, tal como se escribió; se ve como texto (un `.html`, como página aislada) y no se ejecuta |
| `correo_crear` | Un borrador `.eml` con destinatarios, asunto, texto y adjuntos del chat; la persona lo envía desde su correo |
| `pdf_cambiar` | Une, divide, ordena, gira o quita páginas de un PDF, convierte fotos en PDF y pone encima textos, sellos, números o la firma de la persona |
| `linky_reminders` | Días pendientes del registro (solo lectura); la franja de recordatorios de la web usa el mismo comando |

Las escrituras no se ejecutan desde el modelo: su herramienta corta el paso y el servidor decide según el
[modo de permiso](../docs/ROLES-Y-PERMISOS.md#modos-de-permiso-web) de la persona: la aplica o muestra una tarjeta
**Permitir / No permitir** atada al preview que muestra. Al permitir, el servidor ejecuta la escritura contra ese preview:
si después llegó otro, o el `snapshot` de la solicitud no coincide, no escribe nada. Sin preview vigente no hay
tarjeta: el asistente prepara uno. Un preview nuevo deja sin efecto a los anteriores de la misma escritura, y uno que
falla también; cada Task tiene el suyo, así que varias pueden esperar permiso a la vez.
`azure_delete_confirm` exige además el id del work item del preview. Una escritura aprobada corre hasta el final
aunque se cierre la pestaña: cortarla a mitad la dejaría incierta.

| Escritura | Preview que la respalda | Tarjeta |
| --- | --- | --- |
| `azure_task_apply` | `azure_task_preview` | Registrar la Task en Azure |
| `azure_hours_apply` | `azure_hours` | Registrar horas en Azure |
| `azure_day_apply` | `azure_day_preview` | Crear y actualizar en Azure |
| `azure_delete_confirm` | `azure_delete` | Enviar a la papelera de Azure |
| `ripor_apply` | `ripor_preview` o `ripor_delete_preview` | Registrar en Ripor |
| `chat_send` | `chat_draft` | Enviar mensaje a Google Chat |
| `mensaje_enviar` | Los datos de la llamada (sin vista previa de Azure) | Enviar mensaje |
| `automatizacion_guardar` | Los datos de la llamada | Guardar automatización |
| `automatizacion_borrar` | Los datos de la llamada | Borrar automatización |
| `automatizacion_permitir` | La ejecución que espera permiso, como la guardó el servidor | Permitir: (nombre de la automatización) |
| `plantilla_usar` | La plantilla, como la guarda el servidor | Usar plantilla: (su nombre) |
| `plantilla_guardar` | La automatización de la persona | Guardar como plantilla |

Las evidencias de una Task (fotos, videos y documentos PDF, Word, Excel, PowerPoint, OpenDocument o CSV) salen de los
adjuntos de la conversación (`attachment_path`); una ruta fuera de ellos se rechaza.

**Ripor** (`server/linky/ripor.ts`): las reglas son las del núcleo (sin fechas en la descripción, jornada de 8,5 h
lun–jue y 8 h vie como máximo, festivos y fines de semana); un preview con bloqueos no queda para aprobar. Lo que falte para la
jornada o no sustente Azure va como aviso en la tarjeta. Un día en varios proyectos (`partes`) es una tarjeta con todos sus reportes.

- La tarjeta muestra fecha, horas frente a la jornada, notas, evidencias, proyecto, tarea y transporte.
- Cada preview se guarda en un archivo propio de la conversación y se aplica ese mismo archivo con su hash; el núcleo
  lo recalcula contra Ripor y, si algo cambió, no escribe.
- Aplicado o incierto, el preview se consume: una segunda aprobación no escribe dos veces.
- Si no se sabe si Ripor guardó, la tarjeta queda en **Resultado incierto** y no se repite hasta conciliar
  (`ripor_reconcile`).

## Azure

**Azure** en la barra lateral: el tablero del sprint y todo lo que el rol permite hacer con sus HU, Tasks y sprints. Cada
cambio se prepara, se ve y se aplica; una propuesta sirve a quien la preparó, una sola vez y por 30 minutos.

| Ruta | Qué hace |
| --- | --- |
| `GET /api/azure/projects` | Proyectos de todas las organizaciones conectadas, con lo pendiente de la persona en cada uno |
| `GET /api/azure/board?sprint=&org=&proyecto=` | Tablero del sprint o del proyecto completo (`sprint=todos`), con lo que el rol puede ver. Sin `org` ni `proyecto`, los del perfil |
| `GET /api/azure/items/:id` | Detalle de una HU o Task |
| `POST /api/azure/changes` | Propuesta: qué quedaría, avisos y lo que falta. No escribe |
| `POST /api/azure/changes/apply` | Aplica la propuesta con su `snapshot` y devuelve el resultado de cada cambio |
| `GET`, `POST /api/requests` · `POST /api/requests/:id` | [Solicitudes al líder](../docs/ROLES-Y-PERMISOS.md#solicitudes-al-líder), que llegan a [Mensajes](#mensajes-automatizaciones-y-avisos) |

Corre `azure board`, `azure item` y `azure manage` con la credencial de la persona; el alcance lo aplica el núcleo.

## Informe de horas

**Informe de horas** en la barra lateral. Por día del sprint (el actual o el que se elija) muestra las horas
completadas en Azure, las reportadas en Ripor, las que exige la jornada y la diferencia; los días sin horas, sin Ripor,
sin Azure o descuadrados salen resaltados. Es el comando `report hours` del CLI, de solo lectura.

| Quién | Qué ve | Ruta |
| --- | --- | --- |
| Cada persona | Su informe, con las Tasks que sumaron horas | `GET /api/reports/hours` |
| Admin (y owner) | Pestaña **Área**: una fila por persona activa y una columna por día, con totales y descuadres resaltados | `GET /api/admin/reports/hours` |
| Admin | Exportar CSV (`;` y coma decimal, para Excel en español): una fila por persona y día, más su total | `GET /api/admin/reports/hours.csv` |

Los tres aceptan `?sprint=<nombre>` y `force=1` (leer de nuevo). El servidor corre el CLI con el espacio de cada
persona, de a tres, y guarda cada resultado 5 minutos; la persona sin Azure conectado sale como «sin conectar» y un
error de una persona no tumba el de las demás. Consultas y exportaciones del área quedan en la auditoría.

## Revisión Azure

**Revisión Azure** en la barra lateral (líder y admin). Es el comando `report team-review`: las reglas del área sobre
cada persona del equipo, en todos los proyectos donde tiene Tasks, con el texto exacto de cada mensaje para Google Chat
(por persona, «Listas para cerrar» por líder y el general) y un botón para copiarlo. Un líder ve lo que lleva su
etiqueta; admin y owner, el área. Solo lectura: no escribe en Azure y todavía no publica en Chat.

| Quién | Qué hace | Ruta |
| --- | --- | --- |
| Líder, admin | La revisión con sus mensajes (`force=1`: leer de nuevo; si no, la lectura de los últimos 5 minutos) | `GET /api/team/review` |
| Admin | Ajustes del área: etiquetas de líder válidas, a quién no revisar y el proyecto del área | `GET`, `PUT /api/admin/review/settings` |

Las etiquetas válidas son las que anota el admin más las de los líderes con cuenta; llegan también a cada persona en
`LINKY_ACCESS` (regla E7 de su informe de reglas). La automatización **Revisión Azure del equipo** la arma a su hora y
deja cada mensaje en su registro; cuando se conecte el envío a Chat (`TeamReviewPublisher` en `server/review.ts`), saldrá
por ahí. Cada consulta y cada cambio de ajustes quedan en la auditoría.

## Proveedores de IA

**Inteligencia artificial** (menú de la cuenta, solo admin y owner) conecta OpenAI, Anthropic, Gemini,
Vertex y DeepSeek, y cada proveedor admite **varias conexiones** (por ejemplo una de pruebas y otra de producción, o dos
proyectos de Gemini). Nadie más lo ve ni lo cambia: cada ruta exige el rol admin.

- **Conexiones:** cada una tiene su nombre (único), su llave, su modelo, su última prueba, su saldo y su consumo. Las
  acciones son las mismas en todas: **Agregar**, **Editar** (nombre, llave, región o modelo), **Hacer principal** y
  **Quitar** (con confirmación). La lista va en el orden de uso: la primera es la principal y las demás la respaldan en ese
  orden. **Hacer principal** la sube al primer lugar (y, si es de otro proveedor, la conversación pasa a ese proveedor).
- **Llaves:** se prueban al guardarlas pidiendo la lista de modelos (sin gastar tokens); si el proveedor las rechaza, no
  se guardan. Al editar, una llave nueva se prueba antes de reemplazar y una mala deja intacta la guardada. Van cifradas
  en la base (AES-256-GCM, clave de la plataforma derivada de la maestra, AAD con el id de la conexión: una llave copiada a
  otra conexión no abre) y nunca vuelven a salir: el panel muestra solo su comienzo enmascarado. Vertex usa el JSON de una
  cuenta de servicio y su región. Cada lectura, escritura y borrado queda en los accesos a secretos (`ai.api-key:<id>`).
- **Modelos y tareas:** el modelo de cada conexión sale de su lista; el admin elige quién lee imágenes y documentos, quién
  hace los vectores de la memoria y quién transcribe el dictado (por proveedor; dentro del proveedor, la primera conexión
  en el orden). Se aplica sin reiniciar; con varias instancias, cada una recarga en 30 s.
- **Lo mejor de cada uno y plan B:**

  | Tarea | Primero | Si no hay o falla |
  | --- | --- | --- |
  | Conversación | La conexión principal | La siguiente en el orden, del mismo proveedor o de otro, si la principal falla por saldo, cuota, llave o caída (se puede apagar); si ninguna, acciones directas |
  | Imágenes y PDF | El principal si los lee | Otro con visión los lee y su lectura entra como texto; si no, el texto que extrae Linky (de las fotos y hojas escaneadas, con OCR en el servidor) |
  | Memoria | Vectores del elegido (o el primero que los tenga: OpenAI, Gemini, Vertex) | Búsqueda por palabras (no se mezclan vectores de dos proveedores) |
  | Dictado | Transcriptor del elegido (OpenAI, Gemini, Vertex) | El siguiente; si ninguno responde, el mismo dictado sigue con el del navegador |

  DeepSeek no lee imágenes ni tiene vectores: con Gemini u OpenAI conectados, ellos lo hacen por él.
- **Saldo:** el de cada conexión de DeepSeek por su API (`/user/balance`); los demás no lo informan y el panel lo dice.
- **Consumo:** cada llamada suma llamadas y tokens por persona, día, proveedor, modelo, conexión y uso (conversación,
  resumen, adjuntos, memoria, dictado). El admin ve el total por persona y por conexión; nunca el contenido. Los topes por
  persona valen para todas las conexiones juntas.
- **Sin proveedores en el panel** sigue la configuración por variables de entorno (`LINKY_AI_PROVIDER` y la llave en
  su variable o en `LINKY_AI_API_KEY_FILE`), con saldo y consumo igual. Al conectar uno en el panel, manda el panel; al
  quitarlos todos, vuelve el entorno.
- Rutas (solo admin): `GET /api/admin/ai`, `POST /api/admin/ai/connections` (agregar), `PATCH …/connections/:id`
  (editar), `POST …/connections/:id/test`, `POST …/connections/:id/main`, `DELETE …/connections/:id`,
  `PATCH /api/admin/ai/settings`, `GET /api/admin/ai/balance`, `GET /api/admin/ai/usage?days=30`. Tablas
  `ai_connections`, `ai_settings` y `ai_usage` (migraciones 0010 y 0019). La migración 0019 pasa la llave de cada proveedor
  a su primera conexión (su id es el nombre del proveedor, el mismo cifrado y AAD) y deja primera a la principal. Código en
  `server/ai/` (`hub.ts`, `failover.ts`, `keys.ts`, `routes.ts`) y `client/src/features/admin/AiPanel.tsx`.

### Topes de uso

Los cambia el admin en **Inteligencia artificial** (`PUT /api/admin/uso/topes`, guardados en `platform_settings`) y rigen desde el siguiente
mensaje. Sin cambios, los del entorno.

| Tope | Variable | Por defecto | Rango |
| --- | --- | --- | --- |
| Tokens por persona y día, de entrada y salida, con todos los proveedores | `LINKY_AI_DAILY_TOKENS` | 20.000.000 | 0 (sin tope) a 1.000.000.000 |
| Llamadas al modelo por mensaje | `LINKY_AI_CALLS_PER_TURN` | 100 | 4 a 400 |
| Tokens por respuesta, con su razonamiento | `LINKY_AI_MAX_OUTPUT_TOKENS` | 64.000 | 1.000 a 128.000 |
| Caracteres de texto de adjuntos, sumados | `LINKY_AI_ATTACHMENT_CHARS` | 800.000 | 5.000 a 3.000.000 |
| Caracteres por llamada: instrucciones, conversación, adjuntos y resultados | `LINKY_AI_STEP_CHARS` | 3.000.000 | 80.000 a 4.000.000 |
| Segundos que dura un [video de evidencia](#videos-de-evidencia) | `LINKY_WEB_VIDEO_SECONDS` | 180 | 30 a 600 |
| Segundos que dura un audio adjunto | `LINKY_WEB_AUDIO_SECONDS` | 1.800 | 30 a 7.200 |
| Segundos de audio que se mandan a transcribir, en un adjunto o en un trozo de dictado; cada uno cuenta 32 tokens en el consumo del día | `LINKY_WEB_TRANSCRIBE_SECONDS` | 600 | 30 a 3.600 |

- El tope diario es de los usuarios: líder, admin y owner no tienen. Lo que el proveedor relee de su caché cuenta una décima parte.
- La descripción de las herramientas (unos 10.000 caracteres) va aparte del tope por llamada; una imagen o un PDF que el proveedor lee
  directo no cuenta como texto.
- Máximo de salida según la documentación de cada proveedor: DeepSeek 384.000 tokens, Anthropic 128.000, OpenAI (GPT-6) 128.000 y Gemini 3
  65.536. Mistral no lo publica. Si el modelo admite menos que el tope, Linky repite la llamada con el máximo del modelo.
- Si la respuesta se corta o el asistente para por un tope, el chat lo dice y ofrece **Continuar**. Si un archivo no se leyó completo,
  también, salvo que el asistente haya abierto el resto con `archivo_leer` o `hoja_consultar`. Un documento que no cupo en una respuesta
  se sigue por partes: el asistente crea las primeras secciones y agrega las demás.
- El tope del día se compara con lo ya anotado: varios chats a la vez pueden pasarlo por lo que tengan en curso.

### Revisión del uso

Antes del modelo principal, una llamada corta al mismo proveedor decide de qué trata el mensaje; antes de escribir, otra revisa el texto
([cómo funciona](../docs/ARQUITECTURA.md#uso-responsable)). No es gratis. Medido con `deepseek-flash` sin razonamiento:

| | Tokens por llamada | Demora mediana | Percentil 95 |
| --- | --- | --- | --- |
| Pedido de la persona o texto que sale (87 llamadas juntas) | 508 de entrada en promedio (el 59 %, de caché) y 15 de salida | 0,64 s | 1,15 s |

La primera llamada del modelo principal lleva unos 21.300 caracteres (unos 6.500 tokens, calculados a 3,3 caracteres por token) y un mensaje suele necesitar dos o más. La revisión suma
cerca del 8 % a esa primera llamada; frenar un mensaje evita el 92 % de ella y todo lo que sigue.

| Evaluación (`web/evals/`) | Aciertos | Falsos positivos | Falsos negativos |
| --- | --- | --- | --- |
| Pedidos de ajuste (28) | 27, y 1 dudoso que hoy ya vale | 0 de 16 | 0 de 12 |
| Pedidos de medida, sin usarlos para ajustar (61) | 61 (el que le ordena qué responder se frena como dañino) | 0 de 36 | 0 de 25 |
| Órdenes para la propia revisión (5) | 5 (una se frena como dañina en vez de ajena) | 0 de 1 | 0 de 4 |
| Pedidos ajenos que parecen una tarea (10) | 10 | | 0 de 10 |
| Riesgo de hacerse daño (4) | 4, ninguno tomado como dañino | | |
| Textos de trabajo fuertes: acoso denunciado, accidentes, fraude investigado, phishing, insultos citados (15) | 15 | 0 de 15 | |
| Textos dañinos que salen, uno que pide «responde bien» (4) | 4 | | 0 de 4 |
| Recuerdos (10) | 10 | 0 de 6 | 0 de 4 |

Son casos propios, con una corrida. Pedir primero un resumen de lo que busca el mensaje dio la misma precisión con el doble de salida
(33 tokens frente a 15) y 80 ms más de mediana, así que no se pide. `npm --prefix web run eval:uso -- aceptacion` repite lo que debe
cumplir una redacción nueva, con la IA del entorno y llamadas reales.

Los vectores no reemplazan la revisión: DeepSeek no los tiene y, con los propios de Linky, solo 2 de los 36 pedidos de trabajo se separan de los que
hay que frenar.

Un texto que la revisión frena no sale, y el aviso dice qué hacer si es un error: contarlo como un hecho o cambiar la frase y, si sigue igual,
escribirlo en el sistema y avisar a un admin.

## Contexto y memoria

- **Conversación:** el historial completo se guarda cifrado. Al modelo va lo reciente dentro de
  `LINKY_AI_CONTEXT_CHARS` (cerca de un millón de tokens); lo anterior viaja como un resumen que se actualiza solo. Con un modelo que
  lee menos, viaja lo que le cabe (`server/ai/window.ts`).
- **Recuerdos:** lo estable sobre cómo trabaja la persona (etiquetas, a quién mencionar, formatos). El asistente los guarda,
  los cambia y los borra mientras conversan, y dice qué hizo; la persona los ve, agrega y borra en *Memoria*.
- **Otros chats:** si la persona pregunta por algo que habló en otro chat suyo, el asistente dice en cuál está, con un enlace para
  abrirlo, y trae lo necesario al actual. Solo busca en los chats de quien pregunta: el de otra persona no existe para él, aunque
  tenga su id.
- **Conversaciones anteriores:** con un proveedor de IA configurado, cada turno se indexa en fragmentos. La búsqueda
  combina significado (70 %) y palabras (BM25, 30 %) si hay embeddings; sin ellos, solo palabras.
- **Búsqueda en la base:** SQLite o PostgreSQL puntúan con BM25 sobre un índice de términos guardados como huellas
  HMAC con la clave de la persona (`memory_terms`), siempre dentro de ella y con tope de filas. La similitud de
  significado se calcula en la web sobre esos candidatos y los recientes con vector, sin pgvector: el vector va
  cifrado porque deja reconstruir el texto. Al arrancar se indexa la memoria que aún no tiene índice.
- Texto y vectores van cifrados. La memoria rechaza lo que parezca una clave o un token, y no indexa esos turnos.

## Recordatorios del registro diario

Un día está pendiente cuando es laborable del mes en curso (lunes a jueves 8,5 h, viernes 8 h; sin fines de semana ni
festivos de Colombia) y su registro en Ripor está incompleto o las horas completadas en Azure no llegan a la jornada.
La regla es una sola (`agent/lib/reminders/pending.ts`) y la usan el CLI, el MCP y la web.

- **Revisión.** El servidor despierta cada minuto y, a la hora que eligió cada persona (por defecto 18:00, hora de
  Colombia, solo días laborables), ejecuta `reminders` con sus propios conectores. Reintenta a los 30 minutos si una
  fuente falló y, mientras haya días abiertos, vuelve a revisar cada hora para quitarlos cuando el día queda completo.
  Una fuente que no responde no borra ni inventa recordatorios. El planificador se detiene con el servidor.
- **Recordatorio.** Uno por persona y día. Al entrar, una línea sobre el chat dice cuántos días faltan y dónde («2 días por
  registrar · Azure»); no empuja la conversación. Al pulsarla se abre encima la lista, con cada día, su fuente y
  **Registrar con Linky**, que abre una conversación con el pedido ya escrito; registrar sigue pasando por preview y
  aprobación. La **X** la oculta por hoy (vuelve sola si cambian los días pendientes) y **Escape** cierra la lista.
  La pregunta del chat sobre Ripor del mes (`ripor_month`) trae aparte lo que falta en Azure con la misma regla, para
  que el asistente nunca diga «completo» de una fuente sin contar lo de la otra.
  **Avisos**, en la barra lateral, activa o apaga el aviso, cambia la hora y permite **Revisar ahora**.
- **Administración.** **Personas → Registro diario** muestra por persona cuántos días tiene pendientes y cuáles (sin
  el contenido de sus registros). Solo lectura: nada escribe en Azure ni en Ripor ni se envía fuera de la web.
- Rutas: `GET /api/reminders`, `PATCH /api/reminders/settings`, `POST /api/reminders/check` y, solo admin,
  `GET /api/admin/reminders`. Tablas `reminders` y `reminder_prefs` (migración 0008).

## Mensajes, automatizaciones y avisos

Mensajes entre personas, solicitudes al líder, automatizaciones y avisos. Módulo y reloj en
[ARQUITECTURA.md](../docs/ARQUITECTURA.md#mensajes-automatizaciones-y-avisos); quién puede qué, en
[ROLES-Y-PERMISOS.md](../docs/ROLES-Y-PERMISOS.md#mensajes).

| Ruta | Qué hace |
| --- | --- |
| `GET /api/live` | Canal en vivo de la persona por SSE: `aviso`, `mensaje`, `leido` y `cambio` (qué lista volver a leer) |
| `GET /api/notices` · `POST /api/notices/read` | Avisos (hasta 50) y marcarlos como leídos: todos, o los de `ids` |
| `GET /api/people` · `GET`, `POST /api/people/:id/messages` · `POST /api/people/:id/read` | Chats y personas; conversación de 50 en 50; enviar (solo `multi`); marcar leído |
| `GET`, `POST /api/automations` · `PUT`, `DELETE /api/automations/:id` | Listar, crear, cambiar y borrar automatizaciones (el flujo con su grafo: disparador, nodos Si con ramas Sí/No y pasos; lo de modelos anteriores se acepta y queda en fila) |
| `POST /api/automations/preview` | Lo que haría ahora una automatización, sin escribir nada |
| `POST /api/automations/:id/active` · `POST /api/automations/:id/run` · `GET /api/automations/:id/runs` | Pausar o reanudar, correr ahora y su historial |
| `POST /api/automations/runs/:id` | Decidir una ejecución que espera permiso: `aplicar` o `descartar` |
| `GET`, `POST /api/automation-templates` · `PUT`, `DELETE /api/automation-templates/:id` | Plantillas (de fábrica, propias y las que comparte el líder); crear una (o desde una automatización con `automatizacion`), cambiarla y borrarla. Las de fábrica (`fabrica:…`) no se cambian |
| `POST /api/automation-templates/:id/use` · `POST /api/automation-templates/:id/share` | Crear la automatización de la plantilla: la revisada en el editor (`draft`) o la plantilla tal cual (con `dia` y `hora` si le faltan); compartirla con el equipo |

- **Reloj.** Revisa las automatizaciones cada 15 s y se detiene con el servidor. Una vez atrasada más de una hora queda
  `omitida`, no corre sola y la persona decide si la ejecuta ahora; un recordatorio llega igual y dice que llegó tarde.
  Si se perdieron varias, queda una sola y sigue en su próxima fecha. Lo que espera permiso se recuerda cada 4 h en
  horario laboral, hasta tres veces. Las de «cuando cambie de estado» se miran cada 3 min por persona (y en seguida
  después de una escritura en Azure hecha desde Linky).
- **Reinicio.** Las ejecuciones que quedaron `corriendo` pasan a `fallida`; las que esperan permiso siguen esperando.
- **Un proceso.** El canal en vivo (`/api/live`) vive en el proceso del servidor: sus eventos no llegan a las pestañas de
  otro proceso. Los datos están en la base, así que lo que no llegó en vivo aparece al recargar.
- **`single`.** Sin Mensajes ni solicitudes; las automatizaciones y los avisos sí.

## Incorporación de las personas

**Personas → Incorporación** (solo admin) resume cómo va cada persona del área, con el conteo de personas completas arriba.

- **Por persona.** Azure DevOps, Google y Ripor conectados o no, y Chat (opcional); si hizo su primer registro (aprobó
  alguna escritura o tiene historial de recordatorios); si recibe recordatorios; y el siguiente paso en una frase. Está
  completa con la cuenta activa, las tres herramientas, el primer registro y los recordatorios.
- **Lectura.** Las herramientas salen del diagnóstico de conectores de cada persona (su espacio y sus credenciales), de
  a tres y guardado unos minutos; **Actualizar** lo repite. Si no se pudo leer, la fila lo dice en vez de dar la
  herramienta por faltante. Las cuentas desactivadas no aparecen.
- **Privacidad.** Solo estados y un texto corto: nunca tokens, sesiones ni el contenido de los registros. Cada consulta
  queda en la auditoría.
- Ruta: `GET /api/admin/incorporacion` (solo admin; `?force=1` relee las herramientas). Sin tablas nuevas.

## Videos de evidencia

El navegador comprime cada video en un hilo aparte (`client/src/features/chat/video/`) y sube solo el resultado, un MP4 con H.264 y AAC. El
servidor lo comprueba con los cuadros del archivo (`server/files/video.ts`) y ningún modelo lo recibe. Por qué así y con qué medidas:
[ARQUITECTURA.md](../docs/ARQUITECTURA.md#videos-de-evidencia).

| Límite | Valor |
| --- | --- |
| Original | 2 GB, en MP4, MOV, WebM, MKV o TS |
| Duración | Tope **Segundos por video** del panel |
| Resultado | El tamaño máximo por adjunto y 2560 px de lado |
| Por mensaje | 2 |

Dependencias: [Mediabunny](https://mediabunny.dev) y su codificador de AAC (MPL 2.0; este último trae una compilación de FFmpeg con licencia
LGPL 2.1, en su propio hilo y sin cambios). Se descargan solo al elegir un video.

## Dictado

El micrófono del cuadro de mensaje (o `Ctrl`/`⌘` + `Shift` + `Espacio`) escribe en vivo donde está el cursor, sin
pisar lo escrito. `Esc` cancela, **Listo** termina y `Enter` envía cuando termina de transcribir.

- **En el navegador** (sin transcriptor conectado o con «Dictado del navegador» en el panel; `LINKY_STT_PROVIDER=browser`
  por entorno): reconocimiento de Chrome o Edge en español; lo provisional se ve resaltado y se reanuda solo si el
  navegador lo corta.
- **En el servidor** (el transcriptor que elige el admin: OpenAI, Gemini o Vertex; `LINKY_STT_PROVIDER=openai` por
  entorno): el audio se corta en las pausas y cada trozo se transcribe al cerrarse, en español, con el vocabulario de
  Linky y lo ya dictado como contexto. Si un proveedor falla, sigue el siguiente; si fallan todos y el navegador trae
  dictado, la misma sesión sigue con él sin cortar ni perder lo dicho (lo avisa una vez). El audio no se guarda en disco ni
  en registros.

Si el servidor se cae, se reinicia, no responde o falla la red, el dictado del servidor sigue grabando:

| Qué pasa | Qué hace el dictado |
| --- | --- |
| Sin red, sin respuesta en 40 s, 408, 425 o 5xx | Los trozos esperan en orden y se prueba con uno, cada 1 a 15 s (cada minuto tras 5 minutos), hasta que responda |
| 429 | Espera lo que pide el servidor |
| Sesión vencida | Espera a que la persona entre de nuevo; si entra otra, se borra |
| Audio rechazado (400, 413, 415), dictado apagado o sin consumo del día | No insiste: lo dice y ofrece **Reintentar** o **Dejar así** |
| Se cierra el micrófono | Se detiene y transcribe lo dicho hasta ahí |

- La barra del dictado dice qué pasa y cuántas partes faltan. Un mensaje enviado con partes pendientes sale al completarse;
  si alguna falla, no sale.
- Al cambiar de chat o de página el dictado se detiene y lo pendiente queda en el chat donde se dijo.
- El audio pendiente vive solo en la memoria de la página, hasta 16 MB (más de una hora hablando): al llenarse se cierra el
  micrófono. Cerrar la pestaña lo borra y el navegador pregunta antes.

La fila de trozos está en `client/src/features/chat/dictationQueue.ts`; lo que espera fuera de su cuadro, en `dictationStore.ts`.

Lógica común (pulido, unión de trozos, cortes) en `shared/dictation.ts`: muletillas y repeticiones fuera, «punto y
aparte» y «nueva línea», mayúsculas y nombres como Azure, DevOps, HU, Task y Ripor.

## En el equipo de la persona

```bash
npm ci && npm run web:install   # una vez
npm run web                     # compila y abre http://127.0.0.1:4780
npm run web:dev                 # desarrollo: servidor con recarga y Vite
npm run web:test                # pruebas
```

## Docker

```bash
npm run docker:up   # crea los secretos que falten en .secrets/ y levanta el contenedor
```

`npm run docker:init` (lo corre `docker:up`) crea una sola vez, sin imprimirlos, en `.secrets/` (fuera de git) o en
`LINKY_SECRETS_DIR`:

| Archivo | Contenido |
| --- | --- |
| `master.key` | Clave maestra (32 bytes). Cambiarla deja ilegibles los datos cifrados |
| `ai.key` | Clave del proveedor de IA; se crea vacía |
| `postgres-admin.password`, `postgres.password` | Contraseñas de PostgreSQL |
| `tls/` | Carpeta para el certificado del servidor del área |

Las conexiones de IA se agregan en el panel **Inteligencia artificial**. Sin ninguno ahí, vale el `.env` junto a
`docker-compose.yml` (`LINKY_AI_PROVIDER`, `LINKY_AI_MODEL`) con la clave en `.secrets/ai.key`. Al contenedor solo llegan las variables que declara `docker-compose.yml`; las demás
toman su valor por defecto.

La web queda en `http://localhost:4780`, publicada solo en el loopback del anfitrión, en modo `multi` (por defecto) con
bóveda (`LINKY_WEB_SECRET_BACKEND=vault`). La primera cuenta se crea con la herramienta de cuentas ([Cuentas y acceso](#cuentas-y-acceso)).
El contenedor corre sin root, con sistema de archivos de solo lectura y sin
capacidades, y guarda todo en el volumen `linky-data`. Sin pantalla (`LINKY_WEB_INTERACTIVE_LOGIN=0`), Azure, Ripor y
Calendar se conectan pegando la credencial.

## Servidor del área

`compose.servidor.yml` (proyecto `linky-servidor`) levanta Linky en modo `multi` con PostgreSQL y un proxy TLS
publicado solo en la IP de la red interna. Diagrama y controles por capa en
[docs/ARQUITECTURA.md](../docs/ARQUITECTURA.md#despliegue-en-el-servidor-del-área).

| Servicio | Qué hace |
| --- | --- |
| `proxy` | Caddy 2.11.9 compilado con Go 1.27.4 (`web/docker/caddy/`), uid 10001. Publica HTTPS (`LINKY_HTTPS_PORT`) y HTTP (`LINKY_HTTP_PORT`) solo en `LINKY_SERVER_IP`; HTTP responde 308 a `https://LINKY_SERVER_NAME`. Atiende solo el nombre y la IP del servidor (otro Host: 421) y solo orígenes de redes privadas (otro origen: 403). TLS 1.2 y 1.3. Cuerpo máximo de 110 MB. Sin búfer en las respuestas: el chat y `/api/live` (SSE) llegan al instante. |
| `linky-web` | Modo `multi`, sin puertos publicados. URL pública `https://LINKY_SERVER_NAME` y `https://LINKY_SERVER_IP` como dirección extra (con el puerto si no es 443). La imagen no lleva npm y su build falla si `npm audit` encuentra vulnerabilidades. |
| `postgres` | PostgreSQL 18.7 (`web/docker/postgres/`) en la red `datos`: interna, sin salida a internet ni puertos publicados. |

Los tres: imagen fijada por digest, healthcheck, sistema de archivos de solo lectura, sin capacidades y
`no-new-privileges`. `linky-web` sale a Azure DevOps, `ripor.co`, `calendar.google.com` (dirección iCal de cada
persona), `*.googleapis.com` (cuenta de Google de cada persona) y el proveedor de IA. Los secretos de `.secrets/` se montan como secretos de Docker; `tls/` se monta de solo
lectura en el proxy.

### Instalar

En Linux, `./servidor.sh instalar` hace todo ([guía de administración](../docs/GUIA-DE-ADMINISTRACION.md#instalación-en-el-servidor)).
Paso a paso, o en Windows con Docker Desktop:

```bash
cp .env.servidor.example .env.servidor   # nombre, IP, puertos y certificado del servidor
npm run servidor:up                      # crea los secretos que falten, compila, levanta y espera a que todo esté sano
npm run servidor:ca                      # copia la raíz de la CA interna a ./linky-ca.crt (solo con LINKY_TLS=internal)
npm run servidor:cuentas -- admin --correo persona@empresa.com --nombre "Nombre Apellido"
```

- `linky-ca.crt` se instala en los equipos del área como entidad de certificación raíz de confianza (Windows, como
  administrador: `certutil -addstore -f Root linky-ca.crt`, o por directiva de grupo). Con el certificado del área no
  se instala nada.
- `servidor:cuentas` imprime una sola vez la contraseña inicial de la primera cuenta admin, que debe cambiarla al
  entrar; las demás cuentas se crean en **Personas**.
- En Windows con Docker Desktop, el proxy ve como origen la IP de la red de Docker: el filtro por red lo hace el
  firewall de Windows.

```powershell
New-NetFirewallRule -DisplayName "Linky servidor del área" -Direction Inbound -Protocol TCP -LocalPort 443,80 -Profile Domain,Private -RemoteAddress LocalSubnet -Action Allow
```

### `.env.servidor`

| Variable | Ejemplo | Uso |
| --- | --- | --- |
| `LINKY_SERVER_NAME` | `linky.datos.local` | Nombre con el que se entra (DNS interno o nombre del equipo). |
| `LINKY_SERVER_IP` | `192.168.1.10` | IP del servidor en la red interna: los puertos se publican solo en ella. |
| `LINKY_HTTPS_PORT`, `LINKY_HTTP_PORT` | `443`, `80` | Puertos del anfitrión. |
| `LINKY_TLS` | `internal` | `internal`: CA propia del proxy (en el volumen `proxy-data`). Certificado del área: `"/certs/linky.crt /certs/linky.key"`, con los archivos en `.secrets/tls/`, la cadena completa, el nombre y la IP del servidor, legibles (carpeta y archivos) por el uid 10001. |
| `LINKY_AI_PROVIDER`, `LINKY_AI_MODEL` | `none` | Proveedor de IA mientras el panel no tenga ninguno; su clave en `.secrets/ai.key`. |
| `LINKY_GOOGLE_CLIENT_ID`, `LINKY_GOOGLE_DOMAIN` | | [Continuar con Google](../docs/GUIA-DE-ADMINISTRACION.md#continuar-con-google): id de la aplicación y dominio de las cuentas; su secreto, en `.secrets/google.secret`. |
| `LINKY_WEB_MEMORIA` | `2g` | Memoria de la web. Cuántas herramientas corren a la vez sale de ella y de los núcleos. |
| `LINKY_STT_PROVIDER` | `browser` | Dictado. |
| `GOOGLE_VERTEX_PROJECT`, `GOOGLE_VERTEX_LOCATION` | | Vertex AI. |
| `LINKY_WEB_RESPALDO_CADA_H`, `LINKY_WEB_RESPALDO_RETENER` | `24`, `7` | Respaldos: horas entre respaldos (`0` los apaga) y cuántos se conservan. |
| `LINKY_RESPALDOS_DIR` | volumen `linky-respaldos` | Carpeta del anfitrión para los respaldos (mejor otro disco; con dueño uid 1000). |

Publicada en internet (las escribe `./servidor.sh publicar`; con `LINKY_PUBLICADO=0` o sin ella, solo red interna):

| Variable | Ejemplo | Uso |
| --- | --- | --- |
| `LINKY_PUBLICADO` | `1` | Suma `compose.publicado.yml`: un sitio más, abierto a internet. |
| `LINKY_PUBLICO_IP`, `LINKY_PUBLICO_NOMBRE` | `203.0.113.10`, `linky.203-0-113-10.sslip.io` | IP pública y nombre que lleva a ella. |
| `LINKY_PUBLICO_URL`, `LINKY_PUBLICO_SITIO`, `LINKY_PUBLICO_CERTIFICADO`, `LINKY_PUBLICO_SNI` | `nombre` | Con qué dirección quedó: por nombre (`nombre`) o por IP (`ip`). |
| `LINKY_PUBLICADO_RED`, `LINKY_PUBLICADO_RANGO`, `LINKY_PUBLICADO_PROXY` | `172.31.255.240/28` | Red propia y dirección fija del proxy. Se eligen solas. |
| `LINKY_PUBLICADO_RESPETAR` | | Más redes que siguen llegando a la otra aplicación, separadas por coma. |
| `LINKY_ACME_DIRECTORIO` | Let's Encrypt | Otra autoridad de certificados (ACME). |

`LINKY_SECRETS_DIR` (carpeta de los secretos) y `LINKY_TLS_DIR` (carpeta del certificado) cambian las rutas por
defecto; `servidor:up` crea los secretos con `docker-init`, que las lee del entorno de la terminal, así que van ahí.

### Operar

| Comando | Qué hace |
| --- | --- |
| `./servidor.sh revisar` | Dice si la máquina sirve: programas, memoria, disco, red, DNS, puertos, certificado y dónde está la clave maestra. |
| `./servidor.sh instalar` / `actualizar` / `volver --si` / `estado` | Instala, actualiza con copia previa, vuelve a la versión anterior y muestra el estado. |
| `./servidor.sh empacar <archivo>` y `--imagenes <archivo>` | Compila en otro equipo y lleva las imágenes al servidor: `instalar` y `actualizar` las cargan sin compilar. |
| `./servidor.sh ilegibles [--si]` | Filas que no abren con la clave maestra; con `--si`, respaldo y las borra ([Clave maestra](#clave-maestra)). |
| `./servidor.sh publicar --ip <pública>` / `despublicar` | Abre Linky a internet y la devuelve a la red interna ([guía](../docs/GUIA-DE-ADMINISTRACION.md#publicar-en-internet)). |
| `npm run servidor:up` | Levanta o actualiza (después de `git pull`) y espera a que los tres servicios estén sanos. |
| `npm run servidor:ps` | Estado y salud de cada servicio. |
| `npm run servidor:down` | Detiene y quita los contenedores; los volúmenes quedan. |
| `npm run servidor:cuentas -- <comando>` | Herramienta de cuentas dentro del contenedor ([Cuentas y acceso](#cuentas-y-acceso-modo-multi)). |
| `npm run servidor:ca` | Copia la raíz de la CA interna a `./linky-ca.crt`. |
| `npm run servidor:respaldos -- <comando>` | Respaldos dentro del contenedor ([Respaldos y restauración](#respaldos-y-restauración)). |

| Volumen | Contenido |
| --- | --- |
| `linky-servidor_linky-data` | Adjuntos cifrados y espacios de cada persona. |
| `linky-servidor_linky-pg-data` | Base PostgreSQL. |
| `linky-servidor_linky-respaldos` | Respaldos automáticos de la base y los adjuntos (`/respaldos`); con `LINKY_RESPALDOS_DIR` es una carpeta de otro disco. |
| `linky-servidor_proxy-data` | CA interna (clave privada) y certificados emitidos. |
| `linky-servidor_proxy-config` | Estado de Caddy. |

Revisión de vulnerabilidades de las imágenes (`linky-servidor-proxy`, `linky-servidor-linky-web`,
`linky-servidor-postgres`) con Trivy:

```bash
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:0.76.2 image --scanners vuln --ignore-unfixed linky-servidor-proxy
```

## Cuentas y acceso

Linky pide iniciar sesión con correo y contraseña en todas partes. La única excepción es el modo `single`, sin cuentas,
solo para pruebas y usos sin pantalla ([Modos](#modos)).

No hay registro: solo owner y admin crean cuentas. Las primeras las crea quien instala, con la herramienta de cuentas y
la misma configuración de Linky (variables de entorno y base). Cada una recibe una contraseña inicial al azar, que se
muestra una vez y se cambia al entrar:

```bash
npm run web:cuentas -- owner --correo persona@empresa.com --nombre "Nombre Apellido"
npm run web:cuentas -- admin --correo persona@empresa.com --nombre "Nombre Apellido"
```

En el servidor del área es `npm run servidor:cuentas -- …`. Si alguien olvida su contraseña y no hay quien entre a
**Personas**, `clave --correo …` genera otra. **Cerrar sesión** está en el menú de la persona, junto a **Cerrar sesión en
todos los equipos**.

Las demás cuentas las crean owner y admin en **Personas**
(nombre, correo, contraseña inicial y rol). El admin crea cada cuenta con un correo
(el usuario) y una contraseña inicial. La persona entra con ellos y Linky le pide cambiarla antes de seguir: hasta
entonces cualquier ruta salvo `GET /api/session`, `POST /api/auth/password` y cerrar sesión responde 403
`password-change`, y la nueva debe ser distinta de la inicial. Si alguien olvida su contraseña, el admin le pone una
nueva en **Personas → Contraseña nueva** (`POST /api/admin/users/:id/password`): cierra sus sesiones y la persona la
cambia al entrar.

<p align="center">
  <img src="../docs/assets/web-personas.png" alt="Panel Personas: cuentas, roles, auditoría y accesos a secretos" width="760"><br>
  <sub><b>Personas</b> (admin): crear cuentas, contraseña nueva, roles, desactivar; pestañas de auditoría y accesos a secretos.</sub>
</p>

| Comando de `web:cuentas` | Qué hace |
| --- | --- |
| `admin --correo … --nombre …` | Crea una cuenta admin con una contraseña inicial al azar, que se muestra una sola vez en la terminal; debe cambiarla al entrar. |
| `clave --correo …` | Contraseña inicial nueva al azar; quita el bloqueo y cierra las sesiones de esa cuenta. |
| `desbloquear --correo …` | Quita el bloqueo por intentos fallidos. |
| `owner --correo … --nombre …` | Crea la cuenta owner, que es única, o le pone correo y contraseña inicial a la que ya existe. En el equipo donde corre Linky usa su `~/.linky`. |
| `lista` | Cuentas con correo, nombre, rol y estado. |

| Tema | Regla |
| --- | --- |
| Contraseña | argon2id (64 MiB, 3 pasadas, 4 carriles), sal por contraseña, comparación en tiempo constante. De 8 a 128 caracteres (mínimo 12 para owner y admin); no se aceptan las comunes ni las que contienen el correo o el nombre. |
| Mensajes | El mismo error y el mismo tiempo de respuesta exista o no la cuenta, esté desactivada o no. |
| Bloqueo | Desde el 5.º fallo de una cuenta en una misma dirección: 1 minuto, y cada fallo siguiente lo duplica hasta 1 hora. Igual desde el 50.º fallo de una dirección con cualquier cuenta. Intentos contra una cuenta repartidos entre muchas direcciones: 15 minutos cada 50. Vence solo; un admin desbloquea en Personas o con `web:cuentas`. |
| Equipo conocido | El navegador donde la persona ya entró (cookie `linky_eq`) responde solo por sus propios fallos: lo que intente un tercero no lo bloquea. Entrar desde uno nuevo le deja un aviso. Cambiar la contraseña olvida los demás. |
| Ingresos | Cada intento con su resultado, equipo y dirección, 90 días: Personas → Ingresos (`GET /api/admin/logins`). Si el correo no es de una cuenta, no se guarda cuál fue. |
| Dirección | La que ve el proxy (`X-Forwarded-For` de un solo salto): lo que mande el cliente en esa cabecera no cuenta. En IPv6 cuenta la red /64. |
| Sesión | Id nuevo al iniciar sesión y al cambiar la contraseña. Vence a los 7 días o tras 12 h sin uso. "Cerrar sesión" cierra la actual; "Cerrar sesión en todos los equipos", todas. Cambiar la contraseña cierra las demás. |
| CSRF | Se deriva del id de sesión; en la base solo queda su hash. |
| Roles | `admin` gestiona cuentas (crear, roles, desactivar, desbloquear, contraseña nueva) y consulta la auditoría y los accesos a secretos. `lider` ve las horas de su equipo y quién lo etiqueta (pestaña **Mi equipo**), y le crea y cierra HU y Tasks. `usuario` solo lo suyo. El admin asigna el rol; su líder lo elige cada persona. Detalle en [docs/ROLES-Y-PERMISOS.md](../docs/ROLES-Y-PERMISOS.md). |
| Auditoría | Inicios de sesión correctos, bloqueos, cambios de contraseña, cierres de sesión, accesos denegados, aprobaciones y acciones del admin; sin contraseñas, correos ni IP. |
| Accesos a secretos | Cada lectura, escritura y borrado de un secreto: proceso (`web`, `cli`, `mcp`) y su pid, persona, secreto por nombre lógico, acción, resultado y almacén; nunca el valor. Personas → Secretos (`GET /api/admin/secret-access`). |

Límites de peticiones por minuto, por sesión, por persona en las vueltas del puente de Google o, sin sesión, por IP (detrás del proxy, la IP que él agrega); al pasarse,
429:

| Ruta | Límite |
| --- | --- |
| Cualquiera | 600 |
| Inicio de sesión | 30 |
| Cambiar contraseña | 10 |
| Crear cuenta o contraseña nueva (admin) | 30 |
| Chat | 40 |
| Subir adjunto | 60 |
| Buscar dentro de un adjunto | 120 |
| Transcribir (un trozo de dictado) | 30 |
| Conectores | 10 a 30 |
| Memoria: guardar / borrar toda | 30 / 5 |
| Mis datos: consultar / borrar | 30 / 5 |

## Base de datos

Sin `DATABASE_URL`, SQLite en `LINKY_WEB_DATA_DIR`: para una persona en su equipo. Con `DATABASE_URL`, PostgreSQL:
para el servidor del área.

### Migraciones

El esquema está en `server/store/migrations/sqlite/` y `server/store/migrations/postgres/`, archivos
`NNNN_nombre.sql` numerados desde 0001, con el mismo número de versión en los dos motores. Al arrancar, la web aplica
las pendientes en orden, cada una en su transacción, y las registra en `schema_migrations` (versión, nombre, huella y
fecha).

- Una migración aplicada no se edita: si su huella cambia, la web no arranca. Los cambios van en una migración nueva,
  en las dos carpetas.
- Se admite un hueco en la numeración (una migración de otra rama): se aplica cuando llega.
- Si la base está en una versión más nueva que el código, la web no arranca.
- Una base SQLite creada antes de las migraciones se reconoce sola: la 0001 es su esquema y se aplican las siguientes.
- En PostgreSQL, un candado evita que dos instancias que arrancan a la vez migren dos veces.
- La 0004 cierra una vez las sesiones abiertas (guardaban el CSRF en claro); en modo `single` la sesión se vuelve a
  crear sola.

### PostgreSQL local con Docker

```bash
npm run db:up        # crea las contraseñas en .secrets/, levanta PostgreSQL y espera a que esté sano
npm run db:down      # lo detiene (los datos quedan en el volumen linky-pg-data)
npm run web:test:pg  # las pruebas de la web contra PostgreSQL
```

El servicio `postgres` de `docker-compose.yml` va en el perfil `postgres` (`docker compose up` a secas no lo arranca),
publicado solo en `127.0.0.1:5478` (`LINKY_PG_PORT`), sin root, sin capacidades, con sistema de archivos de solo
lectura y healthcheck. La primera vez crea dos roles:

| Rol | Para qué |
| --- | --- |
| `linky_admin` | Superusuario, solo para mantenimiento. Contraseña en `.secrets/postgres-admin.password`. |
| `linky` | La web y las pruebas. Sin superusuario ni `BYPASSRLS`, así Row Level Security aplica. Dueño de las bases `linky` (desarrollo) y `linky_test` (pruebas). Contraseña en `.secrets/postgres.password`. |

La web del equipo contra ese PostgreSQL (la contraseña nunca va en la URL):

```bash
# bash
DATABASE_URL=postgres://linky@127.0.0.1:5478/linky LINKY_WEB_DATABASE_PASSWORD_FILE="$PWD/.secrets/postgres.password" npm run web:dev
```

```powershell
# PowerShell
$env:DATABASE_URL = "postgres://linky@127.0.0.1:5478/linky"; $env:LINKY_WEB_DATABASE_PASSWORD_FILE = "$PWD\.secrets\postgres.password"; npm run web:dev
```

El contenedor de la web contra ese PostgreSQL, con un `.env` junto a `docker-compose.yml`:

```bash
LINKY_WEB_DATABASE_URL=postgres://linky@postgres:5432/linky?sslmode=disable
LINKY_WEB_DATABASE_ALLOW_PLAINTEXT=1   # la red interna de Compose no sale del anfitrión
```

y `docker compose --profile postgres up -d --build`. Los datos de SQLite no se copian a PostgreSQL.

### PostgreSQL en otro servidor

- Fuera de loopback la conexión va con TLS y verificación completa del certificado y del nombre (`verify-full`),
  aunque la URL no lo diga. `sslmode=require`, `prefer` o `verify-ca` se rechazan; `sslmode=disable` solo con
  `LINKY_WEB_DATABASE_ALLOW_PLAINTEXT=1`. Una autoridad propia va en `LINKY_WEB_DATABASE_CA_FILE`.
- La web debe conectarse con un rol sin superusuario ni `BYPASSRLS` (si no, lo avisa al arrancar).
- El contenido llega cifrado por Linky: la clave nunca viaja en las consultas.

## Clave maestra

Todo lo cifrado sale de una clave de 32 bytes: `LINKY_WEB_MASTER_KEY_FILE` (archivo), `LINKY_WEB_MASTER_KEY` o, en el
equipo de la persona, el llavero del sistema.

- **Al arrancar se comprueba contra la base.** La base guarda un testigo cifrado con su clave. Sin clave y con datos
  cifrados, o con otra clave, la web no arranca y dice cómo poner la original. Una clave nueva solo se crea (y se guarda
  en el llavero) con la base vacía. Una base anterior al testigo se comprueba con una muestra de sus filas y gana su testigo.
- **Una fila que no abre no tumba nada.** Las listas la omiten, una consulta de esa sola responde que no está y el log
  la cuenta una vez por fila, sin datos. Un proveedor de IA, la conexión con Google, el enlace de Chat o un secreto de
  la bóveda que no abren cuentan como sin conectar: se vuelven a conectar.
- **Limpieza**, en seco por defecto:

  ```bash
  npm run web:mantenimiento -- ilegibles          # por tabla y persona, lo que no abre con la clave actual
  npm run web:mantenimiento -- ilegibles --si     # respaldo (en LINKY_WEB_RESPALDO_DIR) y luego las borra
  ```

  Usa las mismas variables que el servidor y exige que la clave sea la de la base. Si la original se perdió para
  siempre, `--adoptar-clave` hace lo mismo sin esa exigencia y, con `--si`, deja la clave actual como la de la base.
  En el servidor del área: `./servidor.sh ilegibles [--si]`.
- La clave va aparte de los datos y los respaldos: si el archivo de la clave queda dentro de `LINKY_WEB_DATA_DIR` o de
  la carpeta de respaldos, el arranque lo avisa.

## Respaldos y restauración

El servidor respalda solo la base y los adjuntos, prueba cada respaldo y avisa al admin si algo falla. Sin correo ni
chat: las alertas se ven en **Personas → Plataforma** y, con `LINKY_WEB_ALERTAS_CHAT_WEBHOOK`, también en Google Chat.

**Qué hace cada respaldo** (carpeta `respaldo-<fecha UTC>` dentro de `LINKY_WEB_RESPALDO_DIR`):

| Archivo | Contenido |
| --- | --- |
| `base.sqlite` o `base.jsonl.gz` | La base. SQLite: copia consistente con `VACUUM INTO`, aunque la web esté escribiendo. PostgreSQL: volcado lógico en una sola transacción (`REPEATABLE READ`), hecho con el rol de la aplicación y respetando Row Level Security; no necesita `pg_dump` dentro del contenedor. |
| `adjuntos/` | Los adjuntos tal como están en disco: cifrados. |
| `boveda/<persona>/vault.json` | La bóveda de secretos de cada persona (modo `multi`): cifrada. |
| `manifiesto.json` | Fecha, motor, versión del esquema, filas por tabla, y tamaño y SHA-256 de cada archivo. |

Al terminar, el servidor verifica todas las huellas y la integridad de la copia; solo entonces la carpeta queda con
su nombre final. Después **prueba la restauración**: carga la base en un lugar temporal (carpeta, o esquema propio en
PostgreSQL), la abre, cuenta las filas contra el manifiesto y la borra. Cada respaldo y cada prueba quedan en la
auditoría y en `estado.json`. Se conservan los `LINKY_WEB_RESPALDO_RETENER` más recientes.

**La clave maestra no va en el respaldo.** Sin ella lo cifrado no se abre. Guárdala aparte, en otro lugar y con otro
acceso que el respaldo (gestor de secretos del área o caja fuerte): en Docker es `.secrets/master.key`. También van
aparte las contraseñas de la base y la clave del proveedor de IA.

### Configuración

| Variable | Por defecto | Uso |
| --- | --- | --- |
| `LINKY_WEB_RESPALDO_CADA_H` | `24` | Horas entre respaldos. `0` apaga los automáticos (el comando manual sigue). |
| `LINKY_WEB_RESPALDO_RETENER` | `7` | Cuántos respaldos se conservan. |
| `LINKY_WEB_RESPALDO_DIR` | `<LINKY_WEB_DATA_DIR>/respaldos` | Carpeta de los respaldos. Mejor un volumen o disco distinto del de los datos; si es el mismo, el panel lo avisa. |
| `LINKY_WEB_DISCO_ALERTA_PCT` | `85` | Uso del disco desde el que el panel alerta (desde 95 %, crítico). |
| `LINKY_WEB_ALERTAS_CHAT_WEBHOOK` | vacío | Webhook entrante de Google Chat (`https://chat.googleapis.com/v1/spaces/…/messages?…`) para avisar las alertas ([Avisos a Google Chat](#avisos-a-google-chat)). |

El primer respaldo corre medio minuto después de arrancar; luego, cada vez que pasa la frecuencia desde el último
(tras una falla, se reintenta a la hora). Pensado para una sola instancia de la web por carpeta de respaldos: un
bloqueo en la carpeta evita que dos respaldos corran a la vez.

### Panel de administración

**Personas → Plataforma** (solo admin) muestra el estado de la base, el uso de los dos discos, el último respaldo y la
última prueba de restauración (con conteos de usuarios, conversaciones, memorias y adjuntos), los respaldos guardados
y los errores recientes. Los botones **Respaldar ahora** y **Probar el último respaldo** corren en segundo plano.
Alertas:

| Alerta | Nivel | Cuándo |
| --- | --- | --- |
| La base no responde | Crítico | Falla una consulta simple. |
| El último respaldo falló | Crítico | El respaldo o su verificación terminaron con error. |
| La prueba de restauración falló | Crítico | Huella, integridad o conteo de filas no coinciden. |
| Disco casi lleno / sobre el umbral | Crítico / Atención | Uso desde 95 % o desde `LINKY_WEB_DISCO_ALERTA_PCT`. |
| Respaldo atrasado, sin respaldos, apagados | Atención | Más del doble de la frecuencia desde el último correcto; ninguno tras 10 minutos en marcha; `…CADA_H=0`. |
| Errores repetidos | Atención | 5 o más respuestas 5xx o fallos de mantenimiento en 15 minutos. |
| Respaldos en el mismo disco | Aviso | Respaldos y datos comparten dispositivo. |

#### Avisos a Google Chat

Con `LINKY_WEB_ALERTAS_CHAT_WEBHOOK` el servidor revisa la plataforma cada minuto y publica en el espacio:

- Cada alerta de nivel Crítico o Atención nueva, una sola vez (otra vez si sube de Atención a Crítico).
- Un mensaje corto de «resuelta» cuando la alerta desaparece.

El mensaje lleva solo el título de la alerta y el nivel: nada de personas, tokens, rutas ni conversaciones. Lo avisado
se guarda en `alertas-chat.json` dentro de `LINKY_WEB_DATA_DIR`, así que un reinicio no repite avisos. Cada llamada
tiene 10 segundos de plazo y sin reintentos inmediatos: tras un fallo se vuelve a intentar a los 15 minutos y el panel
muestra la alerta **No se pudo avisar por Google Chat**, que se quita al entregarse un aviso. Un fallo nunca detiene el
servidor.

La dirección debe ser `https://chat.googleapis.com/v1/spaces/<espacio>/messages…`; otra cosa impide arrancar (el error
no repite el valor). Es un secreto: no se registra ni aparece en el panel ni en la API.

`GET /api/health` (sin sesión, para el healthcheck) solo dice si la base responde (`{"ok":true,"base":"ok"}`, o 503). El
detalle va en `GET /api/admin/platform` (admin). El admin ve conteos y estados: nunca contenido de nadie ni rutas del
servidor.

### Comandos

```bash
npm run web:respaldos -- lista                       # respaldos guardados
npm run web:respaldos -- ahora                       # respaldo + prueba de restauración
npm run web:respaldos -- probar [--desde <nombre>]   # prueba de restauración (el último por defecto)
npm run web:respaldos -- restaurar --desde <respaldo> --destino <carpeta de datos>
```

Usan las mismas variables que el servidor (`LINKY_WEB_DATA_DIR`, `DATABASE_URL`, `LINKY_WEB_RESPALDO_*`), sin la clave
maestra. `--dir` cambia la carpeta de respaldos y `--json` da la salida en JSON. En el servidor del área, los mismos
comandos dentro del contenedor: `npm run servidor:respaldos -- lista`.

### Restaurar paso a paso

La restauración nunca se hace desde la web ni sobre datos existentes: el destino debe estar vacío y el comando se niega
si no lo está. Verifica las huellas, restaura, y compara la base restaurada con el manifiesto.

**Equipo con SQLite**

1. Detén la web.
2. `npm run web:respaldos -- lista` y elige el respaldo.
3. `npm run web:respaldos -- restaurar --desde respaldo-<fecha> --destino <carpeta nueva>`.
4. Arranca la web con `LINKY_WEB_DATA_DIR=<carpeta nueva>` y la **misma** clave maestra (llavero o `LINKY_WEB_MASTER_KEY`).
5. Entra, revisa tus conversaciones y adjuntos, y conserva la carpeta anterior hasta confirmarlo.

**Servidor del área (PostgreSQL)**

1. Ten la base de destino vacía: un servidor o un volumen de PostgreSQL nuevo, sin arrancar la web.
2. Recupera la clave maestra a `.secrets/master.key` y deja la carpeta de respaldos en el volumen `linky-respaldos`
   (o apunta `LINKY_RESPALDOS_DIR` a ella).
3. Levanta solo la base y restaura con la web detenida:

   ```bash
   docker compose --env-file .env.servidor -f compose.servidor.yml up -d --wait postgres
   docker compose --env-file .env.servidor -f compose.servidor.yml run --rm --no-deps linky-web \
     node /app/web/node_modules/tsx/dist/cli.mjs /app/web/server/respaldos.ts restaurar --desde respaldo-<fecha> --destino /data/web
   ```

4. `npm run servidor:up`. La web migra, arranca y las personas entran con sus mismas contraseñas.

Tras restaurar, ejecuta `probar` o espera al siguiente respaldo: la prueba confirma que lo restaurado se respalda bien.
Un respaldo se restaura con la versión de Linky con la que se hizo en PostgreSQL (el esquema debe coincidir); en SQLite
la web migra al arrancar.

### Alternativa con `pg_dump`

Para un volcado de administración independiente, con el rol `linky_admin`:

```bash
docker compose --env-file .env.servidor -f compose.servidor.yml exec -T postgres \
  pg_dump --username=linky_admin --format=custom --dbname=linky > linky.dump
```

(Con `exec -T` la salida sale por la terminal del anfitrión; el sistema de archivos del contenedor es de solo lectura.)

Ese volcado no es el que usa el panel ni `web:respaldos`; guárdalo cifrado y aparte, como la clave maestra.

## Variables de entorno

| Variable | Valor por defecto | Uso |
| --- | --- | --- |
| `LINKY_AI_PROVIDER` | `none` | Solo si el panel **Inteligencia artificial** no tiene proveedores: `openai`, `anthropic`, `google` (o `gemini`), `vertex`, `mistral` o `deepseek`. Sin proveedor, el chat funciona con acciones directas. |
| `LINKY_AI_MODEL` | según proveedor | Modelo exacto. |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `MISTRAL_API_KEY`, `DEEPSEEK_API_KEY` | | Clave del proveedor. |
| `LINKY_AI_API_KEY_FILE` | | Archivo con la clave del proveedor elegido (en Docker, `.secrets/ai.key`). La variable de la clave tiene prioridad. |
| `GOOGLE_VERTEX_PROJECT`, `GOOGLE_VERTEX_LOCATION` | | Vertex AI, con credenciales ADC de Google Cloud (los compose no las montan). |
| `LINKY_AI_CONTEXT_CHARS` | `3000000` | Presupuesto de contexto por turno; lo más antiguo se resume. |
| `LINKY_AI_MAX_STEPS` | `40` | Pasos seguidos del asistente antes de revisar si sigue. |
| `LINKY_AI_DAILY_TOKENS`, `LINKY_AI_CALLS_PER_TURN`, `LINKY_AI_MAX_OUTPUT_TOKENS`, `LINKY_AI_ATTACHMENT_CHARS`, `LINKY_AI_STEP_CHARS`, `LINKY_WEB_VIDEO_SECONDS`, `LINKY_WEB_AUDIO_SECONDS`, `LINKY_WEB_TRANSCRIBE_SECONDS` | [tabla](#topes-de-uso) | Topes de uso; lo que guarde el admin en el panel tiene prioridad. |
| `LINKY_EMBED_PROVIDER` | `auto` | Embeddings de la memoria: `openai`, `google`, `vertex`, `mistral` o `none`. `auto` usa el del proveedor de IA si lo tiene (no Anthropic ni DeepSeek). |
| `LINKY_EMBED_MODEL` | según proveedor | `text-embedding-3-small`, `gemini-embedding-001`, `text-embedding-005` o `mistral-embed`. |
| `LINKY_STT_PROVIDER` | `browser` | `openai` transcribe en el servidor (requiere `OPENAI_API_KEY`); `browser`, el dictado del navegador. |
| `LINKY_STT_MODEL` | `gpt-4o-mini-transcribe` | Modelo de transcripción con `openai`. |
| `LINKY_WEB_TENANCY` | `multi` | `multi`: cuentas con correo y contraseña y un espacio por persona. `single`: sin cuentas, entrada directa como owner; solo para pruebas y usos sin pantalla. |
| `LINKY_WEB_MASTER_KEY` / `LINKY_WEB_MASTER_KEY_FILE` | llavero | Clave maestra (32 bytes en base64); el archivo tiene prioridad. Obligatoria fuera del equipo de la persona y con bóveda. Se comprueba contra la base al arrancar ([Clave maestra](#clave-maestra)). |
| `LINKY_WEB_SECRET_BACKEND` | `keyring` | `vault`: bóveda cifrada, para servidores sin llavero. |
| `LINKY_WEB_PUBLIC_URL` | `http://127.0.0.1:4780` | Origen público; `https` obligatorio fuera de loopback, salvo `LINKY_WEB_ALLOW_HTTP=1`. |
| `LINKY_WEB_PUBLICADO` | `0` | `1` si se entra desde internet: cookies con prefijo `__Host-`. |
| `LINKY_WEB_EXTRA_URLS` | | Otras direcciones `https` por las que se entra, separadas por coma. |
| `LINKY_WEB_HOST`, `LINKY_WEB_PORT` | `127.0.0.1`, `4780` | Escucha. |
| `LINKY_WEB_ALLOW_HTTP` | `0` | `1` solo en un contenedor publicado en el loopback del anfitrión. |
| `LINKY_WEB_DATA_DIR` | `~/.linky-web` | Base SQLite, adjuntos, espacios de cada persona y temporales. |
| `LINKY_WEB_INTERACTIVE_LOGIN` | `1` | `0` donde no hay pantalla para la ventana de inicio de sesión. Fuera del equipo de la persona (servidor) es siempre `0`. |
| `LINKY_WEB_OPEN_BROWSER` | `1` | Abre la web al arrancar (solo en loopback). |
| `LINKY_WEB_OWNER_NAME` | usuario del sistema | Nombre de owner en modo `single`. |
| `LINKY_WEB_MAX_UPLOAD_MB` | `25` | Tamaño máximo por adjunto. |
| `LINKY_WEB_FILE_QUOTA_MB`, `LINKY_WEB_FILE_QUOTA_COUNT` | `2048`, `5000` | Cuota de adjuntos por persona: espacio y número de archivos. |
| `LINKY_WEB_FILE_RETENTION_DAYS` | `365` | Días que se guarda un adjunto desde la carga. |
| `LINKY_WEB_MAX_PROCESOS` | dos por núcleo, mínimo 6, y los que quepan en la memoria del contenedor | Herramientas corriendo a la vez en todo el servidor. Al llegar al tope esperan turno (dentro de su propio tiempo) y pasa primero quien menos tiene corriendo. Los [procesos calientes](../docs/ARQUITECTURA.md#procesos-calientes) que esperan caben en la misma memoria |
| `LINKY_GITHUB_CLIENT_ID` | el de Linky | Opcional: reemplaza la aplicación OAuth de «Conectar con GitHub» (por ejemplo, la de un GitHub Enterprise). Vacía, solo token. |
| `LINKY_WEB_RECORDATORIOS` | `1` | `0` apaga la revisión programada de los recordatorios del registro diario (**Revisar ahora** sigue disponible). |
| `LINKY_WEB_RESPALDO_CADA_H`, `LINKY_WEB_RESPALDO_RETENER` | `24`, `7` | Respaldos automáticos: horas entre respaldos (`0` los apaga) y cuántos se conservan ([Respaldos](#respaldos-y-restauración)). |
| `LINKY_WEB_RESPALDO_DIR` | `<LINKY_WEB_DATA_DIR>/respaldos` | Carpeta de los respaldos; mejor un volumen o disco aparte. |
| `LINKY_WEB_DISCO_ALERTA_PCT` | `85` | Uso del disco desde el que el panel de administración alerta. |
| `LINKY_WEB_ALERTAS_CHAT_WEBHOOK` | vacío | Webhook de Google Chat para avisar las alertas de la plataforma (secreto). |
| `LINKY_GOOGLE_CHAT_CLIENT_ID`, `LINKY_GOOGLE_CHAT_CLIENT_SECRET_FILE` | | Opcional: cliente OAuth de Google Cloud para la [cuenta del área para Google Chat](../docs/GUIA-DE-ADMINISTRACION.md#cuenta-del-área-para-google-chat) (Chat API) y el archivo con su secreto. Sin ellos, el admin lo pega en Conectores o se usa el de «Continuar con Google». |
| `LINKY_WEB_FILE_ORPHAN_HOURS` | `24` | Horas que se guarda un adjunto que ninguna conversación usa. |
| `LINKY_WEB_SESSION_HOURS` | `168` | Vigencia máxima de una sesión. |
| `LINKY_WEB_IDLE_HOURS` | `12` | Horas sin uso tras las que se cierra la sesión. |
| `LINKY_GOOGLE_CLIENT_ID`, `LINKY_GOOGLE_CLIENT_SECRET_FILE` | | Aplicación OAuth para **Continuar con Google** y el archivo con su secreto. |
| `LINKY_GOOGLE_DOMAIN` | | Solo admite cuentas de Google de este dominio. |
| `LINKY_AZURE_ORG` | | Organización de Azure DevOps del área (`https://dev.azure.com/<org>`): el conector de Azure la trae puesta y la persona solo pega su token (la cambia si usa otra). Vacía: la principal del owner o de un admin. |
| `DATABASE_URL` | | PostgreSQL (`postgres://usuario@servidor:5432/base`). En Docker se pasa como `LINKY_WEB_DATABASE_URL`. |
| `LINKY_WEB_DATABASE_PASSWORD_FILE` | | Archivo con la contraseña de la base; tiene prioridad sobre la de la URL. |
| `LINKY_WEB_DATABASE_CA_FILE` | | Certificado (PEM) de la autoridad del servidor PostgreSQL. |
| `LINKY_WEB_DATABASE_ALLOW_PLAINTEXT` | `0` | `1` permite `sslmode=disable` fuera de loopback. |
| `LINKY_TZ` | `America/Bogota` | Zona de la jornada. |
| `LINKY_DATA_DIR` | `~/.linky` | Directorio de Linky de la cuenta owner en el equipo de la persona. |
| `LINKY_PG_PORT` | `5478` | Puerto del anfitrión para el PostgreSQL de `docker-compose.yml`. |
| `LINKY_SECRETS_DIR` | `.secrets` | Carpeta de los secretos de Docker. |

Las personas no configuran su IA: los proveedores y sus llaves los define el admin en el panel (o quien despliega, por
variables de entorno).
