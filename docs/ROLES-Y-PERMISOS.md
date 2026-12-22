# Roles, permisos y aprobación de escrituras

Cada cuenta tiene un solo rol, que asigna el admin. Cada rol puede lo del anterior y algo más.

| Rol | En el código | Quién | Qué ve | Qué hace en Azure |
|---|---|---|---|---|
| Usuario | `usuario` | Cada persona del área | Lo suyo en la web; en Azure, lo que su token lee | Crea Tasks bajo HU existentes y trabaja lo asignado a él; crea y clona sus HU donde tiene [«Puedo crear HU»](#puedo-crear-hu) |
| Líder | `lider` | Quien tiene un equipo | Lo suyo, las horas de su equipo y quién lo etiqueta; en Azure, lo que su token lee | En Azure, lo que su token puede cambiar: crea HU y Tasks (para quien sea), las actualiza, asigna y cierra |
| Admin | `admin` | Responsable de Linky en el área | Lo de todas las personas, las cuentas y la auditoría | Lo mismo que un líder, con lo de todas las personas |
| Owner | `owner` | Quien instaló Linky | Lo mismo que admin | Lo mismo que admin; si crea las HU lo elige en su perfil |

Owner no se asigna en **Personas**: la crea quien instala, con `web:cuentas`, y solo hay una. El asistente ayuda a todos por igual a analizar y
redactar; lo que cambia es lo que puede ver y escribir.

### Equipo de un líder

El admin lo define en **Personas**:

- **A cargo de**: a cada persona le asigna su líder (una cuenta activa con rol líder o admin).
- **Etiqueta en Azure**: a cada líder, la etiqueta que su equipo pone en las HU y Tasks (`System.Tags`, p. ej.
  `DAVIS DIAZ`).
- **Cuenta en Azure**: a quien usa en Azure otro correo que en Linky, esa cuenta. Cuenta como de su equipo y ahí se le
  asigna lo que su líder crea por ella.

Con eso:

- **En la web**, su equipo son las personas activas que el admin puso a su cargo. Es lo único que decide qué ve de
  otras personas; nadie se agrega solo a un equipo.
- **En Azure**, escribe, asigna y cierra lo que su token puede cambiar: Azure decide, Linky no le pone un equipo encima.
  Basta su token; no necesita perfil, etiqueta ni personas a cargo. Su equipo (su etiqueta y las personas a su cargo) solo
  sirve para filtrar «lo de mi equipo» y para la etiqueta de lo que crea.
- **HU para alguien que no usa Linky.** La persona se busca en Azure por su correo o su nombre; si no aparece, se dice y no
  se crea. Con el formato del área, la HU lleva la etiqueta de líder que traen las HU de esa persona (o las del servicio):
  si es la de otro líder, la vista previa lo dice y la crea con esa, salvo que el líder pida que vaya con la suya.

El equipo de un admin son todas las personas activas, sin ponérselas a cargo. Al pasar un líder a usuario, su equipo queda
sin líder y él sin etiqueta.

**Líder sin etiqueta.** Si el admin no se la puso, Linky usa la etiqueta de líder del área (las de **Revisión Azure** y las
de los demás líderes) que lo nombra: todas sus palabras, al menos dos, están en su nombre, su correo o su cuenta en Azure,
sin tildes ni mayúsculas («DAVIS DIAZ» ↔ «Davis Díaz Mestra»), y ningún otro líder la tiene puesta. Debe ser una sola: con
ninguna o con varias, no se adivina. No se guarda sola: en **Personas** sale como «Etiqueta deducida» (el admin la confirma
escribiéndola) o, si no hay una, como «Líder sin etiqueta de equipo»; `doctor` también lo avisa. Si tampoco hay etiquetas de
líder en el área, basta su token: «lo de mi equipo» incluye lo que lleva una etiqueta formada con su nombre (nombre y un
apellido: «Davis Diaz Mestra» → DAVIS DIAZ o DAVIS MESTRA), y al escribir cuenta como de su equipo el item cuya etiqueta
lo nombra con la misma regla de arriba. La «Revisión Azure» y «cerrar las listas» de un líder sin etiqueta usan esa misma
etiqueta de su nombre, aunque el admin no haya anotado la lista del área.

**Solicitudes sin líder asignado.** Quien no tiene líder en Linky le pide a cualquier líder: en Mensajes elige a quién, y
en el chat Linky le pregunta a cuál (`lider_pedir` con `para`). Nunca se envía a ciegas a un admin. Una solicitud que llega
por Google Chat se toma de cualquier persona con cuenta en Linky, no solo de las que el líder tiene a cargo.

### Leer y escribir en Azure

- **Leer** (`azure_find`, `azure_board`, `azure_item`, `azure_code`, quién etiqueta, reportes) muestra todo lo que el token de
  la persona puede leer: Azure es quien limita. «Lo mío», «lo de mi equipo» (`team`: lo suyo, lo que lleva su etiqueta y lo
  de las personas a su cargo) o una etiqueta son filtros que se piden, no un recorte. Si nada coincide, la salida dice con qué
  filtros se buscó; si un id pedido no sale, dice si existe con otros filtros o si el token no lo puede leer.
- **Escribir** sí se limita al rol (abajo y en `agent/lib/azure/scope.ts`).
- **Sin perfil.** El perfil se arma solo y nada lo exige: sin proyecto pedido ni en el perfil, se usa el
  proyecto más frecuente entre los items recientes que la persona tiene asignados, creó o cambió (o el único de la
  organización), y la salida lo dice.

Se decidió así porque recortar las lecturas por rol dejaba a un líder sin etiqueta viendo vacío lo que su token sí lee, y el
asistente terminaba inventando por qué. El rol protege lo que se escribe; leer ya lo protege el token.

## Qué ve y qué puede hacer cada rol

| Vista o acción | Usuario | Líder | Admin |
|---|---|---|---|
| Su chat, memoria, adjuntos, conectores, recordatorios e informe de horas | Sí | Sí | Sí |
| Horas del equipo (`GET /api/team/reports/hours`, herramienta `equipo_horas`) | 403 | Su equipo | Todas las personas |
| Quién etiqueta en Azure (`GET /api/team/tags`, herramienta `azure_team`) | 403 | La suya o la que pida | La de todos los líderes o la que pida |
| Revisión Azure del equipo (`GET /api/team/review`, herramienta `report_team_review`) | 403 | Su equipo (su etiqueta y las personas a su cargo) o la etiqueta que pida | El área |
| Crear HU (`allow_hu_create` lo fija el servidor por rol) | Las suyas, donde tiene [«Puedo crear HU»](#puedo-crear-hu) | Para él o su equipo | Para cualquiera |
| Activar o quitar «Puedo crear HU» (`/api/azure/hu-permission`, `/api/team/hu-permission/:id`, herramientas `azure_hu_permission` y `hu_permiso_cambiar`) | El suyo | El suyo y el de su equipo | El de cualquiera |
| Buscar, ver el tablero y el detalle en Azure (`azure_find`, `azure_board`, `azure_item`) | Lo que su token lee | Lo que su token lee; `team`, lo de su equipo | Lo que su token lee |
| PR y commits (`azure_code`) | Los que su token lee | Los que su token lee | Los que su token lee |
| Clonar una HU, con o sin sus Tasks | Las suyas, donde tiene «Puedo crear HU» | Las suyas y las de su equipo | Todas |
| Hojas de cálculo: vincular las propias y pedir cambios en ellas | Sí | Sí | Sí |
| Compartir una hoja (pestaña o filas) y el enlace de Google Chat | No | Con su equipo | Con cualquiera (el enlace de Chat, con su equipo) |
| Plan del área: definir el formato y crear, renombrar o borrar pestañas (`/api/sheets/:id/plan…`) | No (403) | En su hoja del plan, para su equipo y para él | En su hoja del plan, para cualquiera |
| Plan del área: su pestaña | Todo lo que se puede en ella (celdas, fórmulas si las pide, filas nuevas del plan); nunca crear, renombrar ni borrar pestañas ni tocar las de otros | Igual, y las de su equipo desde su hoja | Igual |
| Publicar el puente de Google | No | No | Sí |
| Crear, cambiar o borrar (vacío) un sprint | No | Sí | Sí |
| Mover de sprint o de HU, y lo pendiente de un sprint a otro | Lo asignado a él | Lo que su token puede cambiar | Todo |
| Asignar a otra persona | No | A su equipo | A cualquiera |
| Pedirle algo a su líder (solicitud en Mensajes; `/api/requests`, herramienta `lider_pedir`) | A su líder o, sin líder, a un admin | A su líder o a un admin | No aplica |
| Mensajes con otra persona de Linky (solo modo `multi`) | Sí | Sí | Sí |
| Automatizaciones: avisar, pedirle algo al asistente o pasos de Azure sobre lo propio | Sí | Sí | Sí |
| Automatizaciones: pasos sobre lo de otra persona o cerrar | No | Sí; el alcance de su rol se revisa al correr | Sí; el alcance de su rol se revisa al correr |
| Automatizaciones: crear o clonar HU | Con «Puedo crear HU»; el proyecto se revisa al correr | Sí | Sí |
| Automatizaciones que atienden solicitudes del equipo (regla del líder, solo modo `multi`) | No | Sí | Sí |
| Cerrar HU y Tasks (intent `cerrado`, `azure task --state cerrado`) | No | Las suyas y las de su equipo | Las de todos |
| Actualizar, cambiar de estado o borrar en Azure | Lo asignado a él | Lo que su token puede cambiar | Lo de todos |
| Personas, Plataforma, Incorporación, Registro diario, Ingresos, Auditoría, Secretos (`/api/admin/*`) | 403 | 403 | Sí, solo en `multi` |
| Topes de uso del asistente, duración de los videos y registro de lo que se frenó (`/api/admin/uso`) | 403 | 403 | Sí |
| Informe de horas del área y su CSV | 403 | 403 | Sí |
| Ajustes de la Revisión Azure: etiquetas de líder válidas, a quién no revisar, proyecto del área | 403 | 403 | Sí |
| Asignar rol, persona a cargo y etiqueta | 403 | 403 | Sí (su propio rol no) |
| Crear cuentas, desactivar, desbloquear, poner contraseña nueva | 403 | 403 | Sí, salvo la suya y la de owner (409) |
| Conversaciones, memoria, adjuntos, tokens o aprobaciones de otra persona | 404 | 404 | 404 |
| Aprobar o aplicar registros en nombre de otra persona | No | No | No |
| Iniciar sesión en Google, Ripor o Google Chat con ventana | En el equipo de la persona, con `LINKY_WEB_INTERACTIVE_LOGIN=1`; si no, 409 | | |
| Cuenta del área para Google Chat: conectarla con Google, elegir el espacio, probar y desconectar (`/api/connectors/chat/area`) | Solo ver si está (403 al cambiarla) | Sí | Sí |
| Cliente OAuth de Google Cloud de la cuenta del área (`/api/connectors/chat/area/cliente`) | 403 | 403 | Sí |

El rol no amplía lo que permite Azure: cada quien escribe con su propio token, así que un líder necesita permiso en el
proyecto de su equipo.

Un id ajeno en la dirección o en la API responde como si no existiera (404) y una ruta que el rol no tiene responde 403
y queda en la auditoría. Lo prueban `web/tests/access.test.ts` (todas las rutas, ids ajenos, admin y usuario),
`web/tests/roles.test.ts` (rol, equipo, herramientas) y `tests/area-scope.test.ts` (alcance en Azure).

## Puedo crear HU

Quien en Azure sí puede crear sus propias HU en un proyecto lo habilita en Linky por proyecto y desde ahí crea, clona y
refina sus HU sin pasar por el líder. Líder, admin y owner ya lo hacen por su rol. Nada cambia en la regla de escribir:
cada HU va con vista previa y aprobación, el estilo aprobado y los campos del equipo (`azure fields`), un solo CECO del
área, sin fechas en la descripción y sin mencionar a Linky.

- **La persona** lo activa en **Conectores › Azure DevOps › Crear HU**, en el candado de **HU** del módulo de Azure, en el
  de los nodos de HU de las automatizaciones o en el chat, cuando ella lo pide: `hu_permiso_cambiar` lleva su tarjeta
  Permitir / No permitir en cualquier modo de permiso (`azure_hu_permission` solo lo lee). Si una HU sale bloqueada porque
  la crea el líder, el asistente le ofrece pedírsela o activar el permiso y espera su respuesta. También lo quita ahí.
- **Su líder** (solo a su equipo) o **un admin** (a cualquiera, en **Personas** o en **Conectores › Azure DevOps › Tu
  equipo**) se lo activan o se lo quitan.
- **La comprobación.** Antes de activarlo, Linky pide a Azure validar una HU en ese proyecto (`validateOnly=true`) con el
  token de la persona y los campos obligatorios de su equipo; Azure revisa permisos y reglas y **no guarda nada**. Si Azure
  lo permite, queda `activo`; si no, no se activa y se dice por qué (sin permiso, campo obligatorio, token, proyecto) y se
  ofrece pedírsela al líder. Si quien lo activa es el líder o un admin y la persona aún no conecta Azure, queda `pendiente`
  y se comprueba al conectarlo; pendiente no da permiso.
- **Por proyecto.** Se guarda en la cuenta (`users.hu_projects`) y llega al CLI en `LINKY_ACCESS` (`huProjects`, solo los
  activos): el cliente de Azure deja crear una HU solo en ese proyecto de esa organización. Sin `LINKY_ACCESS` (CLI y MCP
  locales) vive en `~/.linky/hu-permission.json` (`azure hu-permission --on|--off`).
- **Si Azure deja de permitirlo.** Al crear una HU que Azure niega por permisos, nada se escribe, la salida trae
  `permisoHuRetirado` y Linky quita el permiso de ese proyecto (en la web, el servidor al leer esa salida, venga del chat,
  del panel o de una automatización) y ofrece pedírsela al líder.

## Solicitudes al líder

Lo que el rol de una persona no hace (crear una HU sin «Puedo crear HU», cerrar una actividad, reasignar, un sprint) se lo pide a su líder desde
**Azure → Pedir a mi líder** o en el chat (`lider_pedir`). Una solicitud es un mensaje de tipo solicitud en **Mensajes**. Le llega
a la persona a cargo y, sin una, a un admin activo. Pueden pedir los roles usuario y líder; admin y owner no lo necesitan.

Quien la recibe la ve en **Mensajes** con su estado: `pendiente`, `hecha` (con la respuesta, por ejemplo el número de la HU
creada), `rechazada` (con el motivo) o `retirada` (la retira quien la envió, mientras está pendiente). Quien la envió ve el
mismo estado en su chat con esa persona. El líder la atiende con su propia credencial. También puede atenderla una
[automatización de solicitudes](#automatizaciones).

Solo la ven esas dos personas; el texto va cifrado con la clave de quien la envió. Existen en modo `multi`.

## Mensajes

Mensajes uno a uno entre las personas de Linky. Existen en modo `multi`; en `single` no hay con quién escribir.

- **Quién escribe a quién.** Cualquier persona activa puede escribirle a otra persona activa. El rol no limita con quién.
  Un mensaje a una cuenta desactivada responde 409.
- **Quién lo ve.** Solo quien lo escribe y quien lo recibe. Lo hace cumplir la base (Row Level Security); ningún rol, ni
  admin ni owner, tiene una ruta para leer mensajes de otras personas.
- **Lo que escribe el asistente.** Cuando lo escribe en nombre de la persona (por ejemplo, al atender una solicitud), el
  mensaje llega marcado como automático.
- **Orden.** Primero los chats con mensajes, del más reciente al más antiguo. Después, el resto de personas: primero el
  líder, luego su equipo y luego las demás, por nombre.
- **Permiso.** Cuando lo envía el asistente, pide permiso en modo Normal, porque lo lee otra persona (ver
  [modos](#modos-de-permiso-web)).

## Automatizaciones

Una automatización es un flujo en un lienzo: el **disparador** (a una hora, una vez o ciertos días de la semana sin festivos;
cuando una HU o Task cambia de estado; cuando aparece una nueva; cuando empieza o termina un sprint; cuando una Task empieza a
incumplir una regla del área; cuando pasa algo en el espacio de Google Chat, leído con la cuenta del área; cuando cambia una
hoja o un archivo de Drive; cuando llega un correo; o cuando llega una solicitud del equipo), con cuáles HU o Tasks (unas
elegidas o las que cumplan tipo, estado, persona, sprint, etiqueta, título y fecha), nodos **Si** que reparten por **Sí** y
por **No** (hasta 4) y hasta 12 pasos de Azure, hojas, Drive, Google Chat, correo, avisos o IA. Puede tener vigencia (desde y
hasta). Cada persona tiene hasta 60 automatizaciones.

**Lo que ve cada rol en el editor.** En la barra del editor, el rol (con lo que puede automatizar al pasar el mouse) y
**Qué puede cada rol**, una página con la tabla. En la paleta, cada nodo se ve disponible o con candado y su motivo al pasar
el mouse («Solo líder», «Sin IA conectada: la conecta el admin», «Con su disparador»); nada se esconde sin explicación. Los nodos que usan IA llevan la marca **IA** y sus **Reglas para la
IA**; los demás dicen **Sin IA: hace siempre lo mismo**. Las plantillas se agrupan en **Para ti** y **Para líder**; quien
no tiene equipo ve las de líder con candado. El servidor vuelve a exigir el rol al guardar, al probar y al correr: lo que
llega de otra parte (una plantilla, el asistente) con algo que el rol no permite no se guarda.

| Automatización | Usuario | Líder | Admin |
|---|---|---|---|
| Recordar, escribirle a su líder o a la persona de una HU o Task, pedirle algo al asistente | Sí | Sí | Sí |
| Pasos de Azure sobre lo propio: estado, entregar, mover, fechas u horas, crear una Task bajo su HU, comentar, etiquetas, asignárselas a sí misma | Sí | Sí | Sí |
| Pasos de Azure sobre lo de otra persona, asignar a otra persona y cerrar | No | Sí; el alcance de su rol se revisa al correr | Sí; el alcance de su rol se revisa al correr |
| Crear o clonar HU (también al empezar un sprint) | Las suyas, con «Puedo crear HU» en ese proyecto; si no, se le pide al líder | Sí | Sí |
| Correr cuando cambie de estado o aparezca una HU o Task propia, o cuando una propia incumpla una regla del área | Sí | Sí | Sí |
| Correr cuando cambie de estado o aparezca una de otra persona | No | Sí, de su equipo | Sí |
| Escribirle a todo su equipo | No | Sí | Sí |
| Escribir en una hoja de cálculo vinculada por cada HU o Task | Sí, en lo que su hoja le deja cambiar | Sí | Sí |
| Atender solicitudes del equipo con la regla del líder (solo `multi`) | No | Sí | Sí |
| Mantener su pestaña del plan del área | Sí | Sí | Sí |
| Crear desde la pestaña modelo las pestañas del plan de su equipo; la «Revisión Azure» del equipo (para revisar o publicada en el espacio) | No | Sí | Sí |
| Publicar en Google Chat; recordar a quien no tiene Tasks hoy y el informe de horas de la semana, propios | Sí | Sí | Sí |
| Recordar a quien de su equipo no tiene Tasks hoy; informe de horas del equipo; crear el sprint siguiente; cerrar las listas para cerrar | No | Sí | Sí |
| Correr cuando pasa algo en Google Chat (necesita la cuenta del área) | Sus hilos y sus menciones; responde en ellos y vuelve a revisarse a sí misma | Además, los hilos de la revisión y lo que escribe su equipo; vuelve a revisar a quien de su equipo respondió | Como líder, con todas las personas |
| Atender solicitudes que llegan por Google Chat (la misma regla del líder; solo `multi`) | No | De su equipo, respondiendo también en el hilo | Sí |
| Leer una fila, agregar filas; copiar una pestaña en una hoja que vinculó | Sí | Sí | Sí |
| Correr cuando cambie una hoja o un archivo de Drive que ve, o cuando le llegue un correo (asunto, remitente y etiquetas) | Sí | Sí | Sí |
| Drive: crear desde una plantilla, copiar, mover, renombrar, crear carpetas, buscar | Sí, con su permiso de Google | Sí | Sí |
| Subir a Drive o adjuntar su informe de horas o la evidencia de sus Tasks | Sí | Sí, también de su equipo | Sí |
| Subir o adjuntar el informe de horas de su equipo | No | Sí | Sí |
| Compartir un archivo o enviar un correo a su líder y compañeros del área (y responder a quien le escribió) | Sí | Sí | Sí |
| Compartir o enviar a todo su equipo o fuera del equipo; enviar como la dirección del área | No | Sí; fuera del equipo pregunta siempre | Sí; fuera del equipo pregunta siempre |
| **Probar** (vista previa sin escribir) | Sí, con lo que su rol puede guardar | Sí | Sí |
| Ver las «Reglas para la IA» de su líder (solo lectura) | Sí, en su chat con el líder | Las de su líder | No aplica |
| Plantillas: usar las de fábrica de su rol, guardar, editar y borrar las propias | Sí | Sí | Sí |
| Plantillas: compartir las propias (su equipo las ve y las usa, no las cambia; solo `multi`) | No | Con su equipo | Con todas las personas |

Owner tiene lo de admin. Un cambio sobre ids que la persona no puede ver no se guarda.

**Cuándo pide permiso**

- **Cambios en Azure.** Los pasos de Azure seguidos van en una sola vista previa, con las mismas reglas de la tabla de
  [modos de permiso](#modos-de-permiso-web) que el chat y el panel: en modo Normal pide permiso para lo que la tabla marca
  como riesgoso; en Acceso total no pide. Al permitirlo, siguen los pasos que faltan. Las automatizaciones no borran.
- **Mensajes.** Un paso «Escribirle a alguien» lo autoriza la persona al guardar la automatización (el asistente lo muestra en
  su tarjeta y pregunta): a su hora llega como mensaje automático en Linky.
- **«Aplicar sin preguntarme».** La persona lo autoriza al crear la automatización, y entonces se aplica sin preguntar,
  aunque su modo sea Normal. Autorizarlo es decisión de la persona: cuando lo guarda el asistente, la tarjeta lo muestra.
- **HU o Task que cambió.** Si una HU o Task elegida ya no está en la fase en que estaba al programarla o la tiene otra
  persona, siempre se pregunta, aunque tenga «Aplicar sin preguntarme». Al permitirla, Azure rechaza el cambio si el item
  cambió después de la propuesta.
- **Lo que espera permiso.** Se decide en **Esperan tu permiso** o en el chat (`automatizacion_permitir`, con tarjeta en
  cualquier modo). Linky lo recuerda cada 4 horas en horario laboral (lunes a viernes de 7 a 18, sin festivos), hasta tres
  veces. Editar una automatización descarta la propuesta que esperaba.
- **Google Chat.** La vista previa trae cada mensaje y dónde sale (por el enlace del espacio o con la cuenta del área). En
  modo Normal espera permiso; en Acceso total o con «Aplicar sin preguntarme», se publica. Lo ya publicado ese día no se repite
  y un envío que Google no confirmó no se reenvía. **Cerrar las listas para cerrar** pide permiso siempre. La respuesta de la
  regla del líder a una solicitud que llegó por Google Chat va también en su hilo, igual que en Mensajes.
- **Hoja de cálculo.** La vista previa del puente (antes y después de cada celda, los límites de la pestaña) se arma a su
  hora. En modo Normal espera permiso; en Acceso total o con «Aplicar sin preguntarme», se escribe. Al aplicar, el puente
  no escribe si la fila cambió desde la vista previa.
- **Pedido al asistente.** Corre como un chat más de la persona, con sus permisos. Si deja una vista previa por permitir
  (Azure, Ripor, una hoja), la ejecución queda en espera y se permite desde el aviso, el panel o el chat, igual que tocar
  **Permitir** en la tarjeta del chat.
- **Desde el aviso.** Un aviso de algo que espera permiso trae **Permitir** y **No permitir**: es la misma decisión del
  panel, de la persona y sobre lo que muestra la vista previa.
- **Regla del líder.** En modo `crear`, la HU se crea en Azure sin preguntar (la persona que la programó lo autorizó al
  crearla). En modo `preparar` (por defecto), la HU queda lista y espera la aprobación del líder. Si ya hay una HU parecida,
  pide permiso aunque el modo sea `crear`.

- **Drive y correo.** La vista previa trae los nombres reales y el documento ya armado; se hace exactamente eso. En modo Normal
  espera permiso; en Acceso total o con «Aplicar sin preguntarme», se hace. Compartir o escribir fuera del equipo (líder) pregunta
  en cualquier modo, salvo con «Aplicar sin preguntarme». En el chat (`drive_hacer`, `correo_enviar`) es la misma regla, con tarjeta.
- **Plan del área.** La vista previa trae cada celda y cada fila nueva (con la fila de la que copia el formato y las fórmulas). En
  modo Normal espera permiso; en Acceso total o con «Aplicar sin preguntarme», se escribe. Crear pestañas desde la automatización
  del líder sigue la misma regla.

**Solicitudes y el texto de quien pide.** Lo que escribe quien pide se trata como datos, no como instrucciones. El modelo
que lo revisa compara el texto con los criterios del líder y no tiene herramientas: no decide a quién se asigna la HU, en
qué sprint ni con qué etiquetas; eso lo pone la regla. Las **Reglas para la IA** del líder (contexto, qué puede tocar y formato)
le llegan aparte, como reglas: solo propone lo que ahí se permite (crear o clonar una HU, crear Tasks; nunca borrar) y lo demás le
queda al líder. Su equipo las ve sin poder cambiarlas. Si falta algo, Linky se lo pregunta a la persona en el mismo chat
(hasta cuatro veces) y, después, la solicitud se queda en Mensajes del líder. Antes del modelo se revisa que el líder tenga
Azure conectado y su configuración inicial: sin eso no se gasta el modelo y la solicitud le queda a él. La HU va a nombre de
quien pidió según su cuenta en Azure (la de **Personas**, la de su configuración, su correo o su nombre); si no aparece en
Azure o no es del equipo del líder, queda sin asignar o a nombre del líder, según su regla, y se le dice. Lo que se le
responde dice lo que pasó: creada con su número y enlace, esperando el permiso del líder, o que no se pudo y por qué.

**Qué cuenta como de rutina.** Lo que la tabla de modos marca como «Aplica» y un comentario propio en una HU o Task (solo
ese cambio) se aplican sin permiso. Borrar una automatización pide permiso en cualquier modo.

## Cómo lo hace cumplir el servidor

| Capa | Qué revisa |
|---|---|
| Rutas (`security/auth.ts`, `reports.ts`) | Sesión, CSRF y rol: `config.role` en las de admin, y líder o admin en las de equipo |
| Herramientas (`linky/tools.ts`) | `buildToolSet` da a cada rol solo sus herramientas y su esquema; `runTool` y `runApproved` lo revisan otra vez antes de escribir |
| CLI (`agent/lib/azure/scope.ts`) | La web le pasa el rol en `LINKY_ACCESS` en cada llamada (el modelo no puede tocarla), con la etiqueta puesta o deducida. Antes de crear o cambiar un work item, el cliente de Azure lee el item y el usuario del PAT y bloquea lo que está fuera del alcance; el borrado lo revisa al mostrar y al enviar a la papelera. Las lecturas no se recortan |
| Asistente (`ai/system.ts`) | Recibe el rol de la persona, su equipo (personas a cargo y etiqueta) y su líder en lo de la persona: sabe quién cierra, quién crea HU y qué es «su equipo». A un líder no le ofrece pedirle a nadie lo que le toca a él |
| Perfil (`/api/connectors/azure/profile`, `linky_profile`) | No cambia permisos ni identidad: rechaza `creaHu` (solo `azure hu-permission`, que lo comprueba en Azure) y el nombre editado no cuenta como cuenta de Azure, que sale del token |

Sin `LINKY_ACCESS` (CLI y MCP locales) no hay alcance de rol: limitan el PAT y el perfil, y Linky no
cierra work items. Un `LINKY_ACCESS` ilegible cuenta como `usuario`.

## Cuentas y sesiones

- Las crea el admin en **Personas** con nombre, correo (usuario), contraseña inicial, rol, persona a cargo y
  etiqueta. Sin enlaces de invitación ni enlaces mágicos.
- Con la contraseña inicial (o la que pone el admin si la olvidó) solo puede ver su sesión, cambiarla o salir: el resto
  responde 403 `password-change` hasta que la cambie por una suya, distinta de la inicial.
- La persona cambia su contraseña cuando quiera; eso cierra sus otras sesiones.
- Cada inicio de sesión crea una sesión nueva y propia (cookie `HttpOnly`, `Secure`, `SameSite=Strict`).

Linky no tiene registro: solo owner y admin crean cuentas, en **Personas**. Las primeras (owner y admin) las crea quien
instala con `web:cuentas` (contraseña inicial al azar, mostrada una vez); contraseñas, bloqueo y sesiones en
[web/README.md](../web/README.md#cuentas-y-acceso).

Los informes de equipo y del área los arma el servidor corriendo `report hours` con el espacio y las credenciales de
cada persona: llegan horas por día y totales, nunca una credencial, y cada consulta queda en la auditoría. El contenido
y los secretos de cada persona están cifrados con claves por persona ([DATOS-SENSIBLES.md](DATOS-SENSIBLES.md#claves)).

## Política de aprobación de escrituras

Aplica a toda escritura en Azure DevOps, Ripor, Google Chat y hojas de cálculo, desde el CLI, el MCP o la web:

1. **Vista previa.** Linky arma la propuesta completa (campos, horas, evidencias) y calcula una huella de su contenido
   (`snapshotHash`).
2. **Revisión.** La persona ve exactamente lo que se va a escribir.
3. **Permiso.** Solo la persona dueña del registro lo da: con su "sí" en el CLI y el MCP o, en la web, según el
   [modo de permiso](#modos-de-permiso-web) que eligió: la tarjeta **Permitir / No permitir** atada a la vista previa que
   muestra, o la aplicación directa de lo que su modo no pregunta. Por MCP, la herramienta de aplicar exige
   `approved: true` y el `snapshot`.
4. **Aplicación.** El CLI escribe solo si la huella aprobada coincide con la vista previa vigente y el item sigue en el
   alcance de su rol; si algo cambió, se rechaza y se vuelve a proponer. En la web, la vista previa de Ripor aplicada
   (o incierta) se consume: aprobar dos veces la misma tarjeta no escribe dos veces.
5. **Conciliación.** Si el resultado queda incierto, se revisa el destino antes de repetir. Nunca se reintenta a
   ciegas.
6. **Auditoría.** En la web queda registrado cada permiso dado, negado, reemplazado o aplicado sin preguntar (con el
   modo), y cada cambio de modo, con la persona y la herramienta, sin contenido ni secretos.

7. **Contenido.** En la web, el texto final se revisa antes de escribirlo. Si puede hacerle daño a alguien, no se escribe
   en ningún modo, ni con el clic de la persona. Si la revisión no contesta, lo que se iba a aplicar solo pide permiso
   ([cómo funciona](ARQUITECTURA.md#uso-responsable)).

### Modos de permiso (web)

Cada persona elige el suyo en el cuadro de escribir (`PATCH /api/me/permissions`); rige desde la siguiente escritura.
Lo decide el servidor con la vista previa (`web/server/linky/permissions.ts`): el asistente no puede cambiarlo.

| Escritura | Normal (por defecto) | Acceso total |
|---|---|---|
| Borrar en Azure o en Ripor | Pide permiso | Pide permiso |
| Crear una Task, pasarla a planeación o En Curso, cambiar su título, descripción, etiquetas, fechas o estimado | Aplica | Aplica |
| Poner la entrega planeada que falta en el sprint | Aplica | Aplica |
| Entregar o pasar a cualquier otro estado, registrar horas, asignar a otra persona | Pide permiso | Aplica |
| Vista previa con un aviso de regla del área, con bloqueos o que no se pudo revisar | Pide permiso | Aplica; con bloqueos el CLI no la deja pasar |
| Con `azure_manage`: un solo item con cambios de rutina, moverlo de sprint o crear una Task propia | Aplica | Aplica |
| Con `azure_manage`: varios cambios, una HU nueva o clonada, sprints, cierres, asignar a otra persona | Pide permiso | Aplica |
| Borrar un sprint (solo vacío) | Pide permiso | Pide permiso |
| Plan del día (varios items), horas del día, Ripor, Google Chat, hojas de cálculo | Pide permiso | Aplica |
| Comentar en una HU o Task (un comentario propio, solo ese cambio) | Aplica | Aplica |
| Mensaje a otra persona de Linky (`mensaje_enviar`, lo escribe el asistente) | Pide permiso | Aplica |
| Guardar una automatización | Aplica; si escribe a otras personas, pide permiso | Aplica |
| Ver qué haría una automatización (`automatizacion_probar`, solo lectura) | Aplica | Aplica |
| Cambiar una automatización guardada (`automatizacion_cambiar`: la tarjeta dice antes → después), pausarla o activarla (`automatizacion_activar`) | Pide permiso | Aplica |
| Duplicar una automatización (`automatizacion_duplicar`: la copia queda en pausa) | Aplica | Aplica |
| Ver sus corridas y por qué falló una (`automatizacion_corridas`, solo lectura) | Aplica | Aplica |
| Guardar una automatización que escribirá en Azure sin preguntar (autorizada por la persona, o regla del líder en modo `crear`) | Pide permiso | Aplica |
| Borrar una automatización (`automatizacion_borrar`) | Pide permiso | Pide permiso |
| Permitir lo que una automatización dejó esperando (`automatizacion_permitir`); no permitirlo aplica | Pide permiso | Pide permiso |
| Crear una automatización con una plantilla (`plantilla_usar`) | Como guardar una automatización | Como guardar una automatización |
| Guardar una automatización como plantilla (`plantilla_guardar`); compartiéndola con el equipo | Aplica; compartiendo, pide permiso | Aplica |

El modo no amplía lo que el rol permite: el rol y el CLI se revisan igual antes de escribir. En los dos modos hay vista
previa y la tarjeta queda en el chat con lo que se escribió.

Mientras un permiso está pendiente la conversación sigue: el asistente atiende lo demás, se lo recuerda a la persona y la
interfaz lo deja a la vista. Otra vista previa de la misma escritura reemplaza el permiso anterior, que ya no se puede
aplicar; cada Task conserva la suya, así que varias pueden esperar a la vez.

La papelera de Azure sigue el mismo flujo: `azure delete --id` muestra el work item y su huella (organización, id y
revisión), y `--approve --snapshot <hash>` lo envía a la papelera (recuperable desde Azure) solo si sigue igual. En la
web, `azure_delete_confirm` exige el `snapshot` y el id del último preview de `azure_delete` en la conversación; si no
coinciden, se cancela sin ejecutar nada.

Cerrar work items lo hacen líder (lo que su token puede cambiar), admin y owner. Para un usuario, y en el CLI y el MCP locales, un intent
`cerrado` se rechaza en el preview (CLI, MCP y web) con el comando para pedir `entregado`, y el apply bloquea cualquier
cambio a un estado de cierre. Removido nunca se aplica como estado: eso es la papelera.
