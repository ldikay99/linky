# Manual de uso

Para cualquier persona del área. Si administras el servidor, ve a la [guía de administración](GUIA-DE-ADMINISTRACION.md);
si algo falla, al [procedimiento de soporte](SOPORTE.md).

## Contenido

1. [Qué es Linky](#qué-es-linky)
2. [Primer ingreso](#primer-ingreso)
3. [Conectar Azure, Google y Ripor](#conectar-azure-google-y-ripor)
4. [Registrar tu día por chat](#registrar-tu-día-por-chat)
5. [Adjuntar archivos](#adjuntar-archivos)
6. [Registrar tu día por CLI o MCP](#registrar-tu-día-por-cli-o-mcp)
7. [Aprobar](#aprobar)
8. [Ripor del mes](#ripor-del-mes)
9. [Gestionar Azure](#gestionar-azure)
10. [Informe de horas del sprint](#informe-de-horas-del-sprint)
11. [Recordatorios del registro diario](#recordatorios-del-registro-diario)
12. [Alertas](#alertas)
13. [Reglas del área en Azure](#reglas-del-área-en-azure)
14. [Reglas de la jornada](#reglas-de-la-jornada)
15. [Preguntas frecuentes](#preguntas-frecuentes)

## Qué es Linky

Linky reúne lo que hiciste en el día (Tasks de **Azure DevOps**, reuniones de **Calendar**, correos de **Gmail** y,
si desarrollas, commits y PRs) y lo deja registrado en **Azure DevOps** (horas y estados) y en **Ripor** (reporte
diario). Opcionalmente publica tus mensajes de inicio y cierre de jornada en **Google Chat**.

Tú escribes o dictas lo que necesitas y revisas lo que Linky propone. **Tú decides cuándo te pide permiso para escribir** y Linky
no inventa horas, tareas ni reuniones: si falta información, te pregunta.

Se usa de tres formas, con las mismas reglas:

| Forma | Para quién |
|---|---|
| **Web** (chat en el navegador) | La más simple. En el servidor del área o en tu equipo |
| **CLI** (`npm run linky -- <comando>`) | Quien prefiere la terminal; la salida es JSON |
| **MCP** (tu asistente de IA) | Quien ya trabaja con un asistente que opera Linky por ti |

## Primer ingreso

Usa la web de Linky.

1. Tu administrador te da tu correo (es tu usuario) y una contraseña inicial.
2. Entra con ellos: Linky te pide cambiarla antes de seguir. La nueva, distinta de la inicial, tiene de 12 a 128
   caracteres, sin ser una contraseña común ni contener tu correo o nombre.
3. Después entras con tu correo y tu contraseña. La sesión dura hasta 7 días o 12 horas sin uso.
4. Linky mira primero en tu Azure, tu Ripor y tu calendario, y te pregunta una cosa a la vez. Casi todo es confirmar:

| Pregunta | De dónde sale la propuesta |
|---|---|
| Azure DevOps | Conectas tu organización con un token personal (PAT) |
| Proyecto | Donde tienes más Tasks |
| Etiqueta de tu líder | La que llevan tus Tasks, o la del líder que te asignó el admin |
| A qué te dedicas | Lo escribes tú; en qué trabajas sale de tu proyecto y tus HU |
| Horario | El de la jornada, para confirmar o cambiar |
| Google | Conectas tu cuenta |
| Ripor | El proyecto, la tarea y el transporte de tu último día reportado |
| Reuniones | Los eventos de tus últimas tres semanas: marcas cuáles son de trabajo |
| Google Chat | Solo en tu equipo, si avisan ahí la entrada y la salida |
| Repositorios | Solo si programas |

Cada respuesta queda guardada. **Cambiar** corrige una sin repetir las demás, y si sales a la mitad sigues donde ibas,
también desde otro equipo. Quién crea HU y cierra Tasks lo define tu rol.

Puedes **Terminar después**: la configuración sigue en la barra lateral (**Configuración inicial** y **Conectores**).

<p align="center">
  <img src="assets/web-configuracion.png" alt="Configuración inicial: una pregunta a la vez" width="720">
</p>

## Conectar Azure, Google y Ripor

Abre **Conectores** en la barra lateral. Cada uno muestra su cuenta, el vencimiento del token y cuándo se revisó, y se
refresca (**Revisar**) o se desconecta por su lado. Antes de guardar una credencial, Linky comprueba que sirva.

| Estado | Qué significa |
|---|---|
| Conectado | Se comprobó y funciona |
| Sesión vencida, Token vencido, Permiso vencido | Hay que conectarlo de nuevo |
| Sin respuesta | El servicio no contestó; tu conexión sigue guardada |
| Falta configurar | Conectado, pero falta elegir algo |
| Sin conectar | Nunca se conectó o lo desconectaste |

<p align="center">
  <img src="assets/web-conectores.png" alt="Panel de conectores" width="720">
</p>

**Azure DevOps** (desde la web)

1. En Azure DevOps: *User settings → Personal access tokens*, nuevo token con **Full access** y **90 días**.
2. En **Conectores → Azure DevOps** pega la dirección de tu organización (`https://dev.azure.com/<org>`) y el token.
   El token se guarda cifrado y no se vuelve a mostrar.
3. Si la tarjeta dice **Falta configurar**, pulsa **Configuración inicial** y responde lo que falte.

Linky lee el vencimiento del token del correo que Azure envía al crearlo y te avisa 7 días antes: no lo anotas tú.
Detalle de permisos: [PERMISOS-PAT.md](PERMISOS-PAT.md).

**Google, Ripor y Google Chat**

En tu equipo, el inicio de sesión abre una ventana del navegador de Linky una sola vez. En el servidor del área no
hay ventana; en **Conectores**:

- **Ripor:** abre `ripor.co/u/horas` con tu sesión → F12 → Red → clic derecho en una petición → *Copiar como cURL*, y
  pégalo.
- **Google:** pulsa **Continuar con Google** y acepta; Linky solo puede leer tu Calendar y tu Gmail. Si tu servidor no
  tiene ese botón: en Calendar, *Configuración → tu calendario → Dirección secreta en formato iCal*, cópiala y pégala
  (sin Gmail). Google Chat funciona solo desde Linky en tu equipo.

Lo pegado se guarda cifrado y no se vuelve a mostrar. Desde la terminal de tu equipo:

```bash
npm run linky -- google login                  # Calendar, Gmail, Chat y Ripor con Google
npm run linky -- ripor login
npm run linky -- ripor catalog --recent         # proyecto, tarea y transporte de tu último día
npm run linky -- ripor setup --answers <archivo que imprime catalog> --project "<proyecto de área>" --transporte "<transporte>"
npm run linky -- chat login                    # opcional
npm run linky -- calendar meetings --weeks 3   # luego calendar confirm|ignore --title "<evento>"
npm run linky -- doctor                        # todo en verde
```

El proyecto de Ripor es el de tu **área**, distinto de los proyectos de Azure.

## Varios chats a la vez

Linky sigue trabajando aunque cambies de chat, recargues o cierres la pestaña; al volver ves lo que lleva y lo que falta.
Puedes tener todos los chats que quieras y hasta 3 trabajando a la vez. En la barra lateral, los tres puntos marcan los
que están trabajando y el punto blanco, los que terminaron mientras mirabas otro. **Detener** para solo el chat abierto.

## Registrar tu día por chat

Escribe o dicta (micrófono del cuadro de mensaje, o `Ctrl`/`⌘` + `Shift` + `Espacio`). Ejemplos:

| Dices | Linky hace |
|---|---|
| «¿Qué hice hoy?» | Junta Azure, reuniones, Ripor y commits del día; dice qué fuente no cargó |
| «Registra esas horas en Azure» | Propone horas reales por Task y espera tu aprobación |
| «Registra mi día en Ripor» | Arma el reporte con lo que hay en Azure y espera tu aprobación |
| «¿Qué me falta en Ripor este mes?» | Lista los días pendientes |
| «Estado» | Revisa tus conexiones (`doctor`) |

Puedes adjuntar fotos y archivos como evidencia ([Adjuntar archivos](#adjuntar-archivos)).

<p align="center">
  <img src="assets/web-dia.png" alt="El asistente resume el día" width="720">
</p>

## Adjuntar archivos

Con el clip, arrastrando o pegando. Linky mira el contenido de cada archivo, no su nombre: un archivo con la extensión
equivocada se acepta o se rechaza por lo que realmente es. Hasta 12 por mensaje y 25 MB cada uno (el límite lo fija tu
administrador).

| Tipo | Qué pasa |
|---|---|
| **Imágenes**: JPEG, PNG, GIF, WebP, HEIC y HEIF (iPhone), AVIF, TIFF, BMP, ICO | Las que la IA y Azure no leen (HEIC, AVIF, TIFF, BMP, ICO) se guardan convertidas a JPEG o PNG, y el chip lo dice. Las muy grandes se reducen a 2560 px por lado |
| **Fotos RAW de cámara** (CR2, CR3, NEF, ARW, DNG, ORF, RW2, RAF…) | Se guarda la vista previa JPEG que trae el archivo; los datos del sensor no se leen. Si no trae vista previa, se rechaza |
| **SVG** | Se guarda tal cual y el asistente lo lee como texto (no lo dibuja) |
| **PDF**, **Word** (.docx, .doc), **Excel** (.xlsx, .xls), **PowerPoint** (.pptx, .ppt) | El asistente lee el texto, las hojas (hasta 2000 filas y 60 columnas por hoja) y las diapositivas con sus notas. Las imágenes y gráficos dentro de los documentos no se leen |
| **OpenDocument** (.odt, .ods, .odp) y **RTF** | Igual: se lee el texto |
| **Pages, Numbers y Keynote** | Su texto está en un formato que Linky no lee; sí se ve la vista previa que trae el paquete, y el asistente la recibe si su modelo lee imágenes |
| **Texto, CSV, JSON, Markdown y código** | Se leen completos (hasta 400 000 caracteres). Los CSV de Excel en español (con «;» y tildes) también |
| **Correos** (.eml, .msg) | Se leen el remitente, los destinatarios, la fecha, el asunto y el cuerpo; de los adjuntos del correo se lista el nombre y no se abren |
| **Audio y video** | Se guardan, se pueden reproducir y adjuntar. Si el servidor tiene transcripción, el asistente recibe lo que se dice (hasta 12 MB); si no, o si no se pudo, recibe ese hecho y no inventa el contenido. Del video solo se transcribe el audio |

**Comprimidos** (zip, rar, 7z, gz, tar, bz2, xz, iso…) no se adjuntan: Linky responde con un mensaje claro, también si
el archivo se llama `.pdf` o `.jpg`. Los documentos de Word, Excel, PowerPoint, OpenDocument y las apps de Apple son ZIP por dentro y sí se
aceptan. Abre el comprimido y adjunta cada archivo por separado.

Un archivo dañado, protegido con contraseña o demasiado pesado de procesar no tumba nada: si es una imagen se rechaza con
el motivo; si es un documento se guarda y el chip avisa «No se pudo leer su contenido: el asistente no lo verá». Lo
que el asistente no pudo leer de un archivo se lo dice Linky tal cual, para que no lo adivine.

### Fotos de evidencia en una Task

Cuando Linky prepara una Task con fotos, la tarjeta de permiso muestra **cada foto** (miniatura y nombre) y **a qué Task
o HU va**. Antes de permitir puedes **quitar** una foto, **pasarla a otra Task** que también espera permiso o **agregar**
una foto de la conversación; la vista previa se rehace con ese cambio y **Permitir** escribe exactamente lo que ves.

<p align="center">
  <img src="assets/web-evidencia-tarjeta.png" alt="Tarjeta de permiso de dos Tasks con sus fotos de evidencia" width="720">
</p>

## Registrar tu día por CLI o MCP

Con MCP, el asistente ejecuta las herramientas (`linky_day`, `azure_hours`, `ripor_preview`…) y te muestra cada
preview. Con CLI, tú ejecutas el comando; cada comando acepta `--help`.

```bash
npm run linky -- day --date 2026-11-25         # todo el día en una llamada (--all, --mail opcionales)
npm run linky -- azure hours --date 2026-11-25 # propuesta de horas por Task (preview, no escribe)
npm run linky -- azure hours --apply --approve --snapshot <hash>
npm run linky -- ripor preview --auto --date 2026-11-25
npm run linky -- ripor apply --approve --by <tu nombre> --snapshot <hash>
```

Para un día ya pasado usa su `--date`: al aplicar, las Tasks que iniciaron ese día quedan con inicio ese día y sus
horas cuentan para él en el informe de horas.

El `<hash>` es el `snapshotHash` del preview que acabas de revisar. La tabla completa de comandos y herramientas MCP
está en el [README](../README.md#comandos-y-herramientas-mcp).

## Aprobar

Linky siempre arma una vista previa antes de escribir. Cuándo te pregunta depende del modo que elijas junto al cuadro de
escribir:

| Modo | Qué hace |
|---|---|
| **Normal** | Aplica lo simple y reversible (crear una Task, pasarla a En Curso, poner su entrega planeada) y pide permiso para borrar, entregar, registrar horas, Ripor, Google Chat y cambios en lote |
| **Acceso total** | Solo pide permiso para borrar |

- Cuando pide permiso aparece una tarjeta con lo que se va a escribir, el motivo y los botones **Permitir** y **No
  permitir**.
- Puedes seguir conversando con un permiso pendiente: queda una franja encima del cuadro de escribir y Linky te lo recuerda.
- Si quieres un cambio, escríbelo: Linky prepara la propuesta nueva y la anterior deja de valer.
- Por MCP o CLI siempre se pregunta: respondes «sí» al asistente (herramienta con `approved: true`) o pasas `--approve`
  con el hash.
- Si algo cambió entre la vista previa y tu permiso, no se escribe nada y Linky propone de nuevo.
- Si el resultado queda **incierto** (no se sabe si Ripor o Azure guardó), no repitas: pide conciliar
  (`ripor reconcile`, `azure task reconcile`, `chat reconcile`).

<p align="center">
  <img src="assets/web-aprobar-azure.png" alt="Tarjeta de aprobación de horas en Azure" width="49%">
  <img src="assets/web-aprobar-ripor.png" alt="Tarjeta de aprobación del reporte de Ripor" width="49%">
</p>

Las descripciones no llevan fechas (la fecha va solo en su campo). Cerrar le corresponde a tu líder: puedes pedírselo
desde Linky.

## Ripor del mes

```bash
npm run linky -- ripor month --suggest         # días laborables pendientes del mes, con propuesta
npm run linky -- ripor preview --auto --date <día pendiente>
```

En el chat: «¿Qué me falta en Ripor este mes?». Se registra un día a la vez, cada uno con su aprobación. Sábados,
domingos y festivos de Colombia no se exigen; si trabajaste uno, pídelo para esa fecha.

<p align="center">
  <img src="assets/web-ripor-aprobado.png" alt="Reporte de Ripor registrado" width="720">
</p>

## Gestionar Azure

En la web, **Azure** (barra lateral) muestra el sprint con sus HU y Tasks: las tuyas, las de tu equipo si eres líder o las de
todas las personas si eres admin. Filtra por persona, estado o texto y elige otro sprint arriba.

- **Elige uno o varios items** y abajo salen las acciones: editar, cambiar de estado, mover de sprint, clonar y, si eres
  líder o admin, asignar y cerrar.
- **Task**, **HU** y **Sprints**, arriba, crean lo nuevo. En Sprints también se cambian fechas, se pasa lo pendiente a otro
  sprint y se borra uno vacío. HU y sprints son de líder y admin.
- Siempre ves cómo quedaría antes de aplicar, y al final qué quedó y qué no, con su enlace.
- Si algo le corresponde a tu líder, **Pedir a…** le envía la solicitud. La respuesta llega a la pestaña **Solicitudes**, donde
  un líder ve lo que le pide su equipo.

<p align="center">
  <img src="assets/web-azure.png" alt="Panel de Azure con el sprint y dos Tasks elegidas" width="720">
</p>

En el chat pides lo mismo con tus palabras, y varias cosas a la vez: «clona esta HU al siguiente sprint con sus Tasks»,
«pasa lo pendiente de Ana al sprint que viene», «¿qué PR me falta revisar?».

```bash
npm run linky -- azure board                                # el sprint
npm run linky -- azure find --state abiertos --person yo
npm run linky -- azure manage                               # crear, clonar, mover, cerrar: opciones y ejemplo
```

## Informe de horas del sprint

En la web, **Informe de horas** (barra lateral). Por día del sprint muestra las horas completadas en Azure, las
reportadas en Ripor, las que exige tu jornada y la diferencia. Los días sin horas, sin Ripor, sin Azure o con horas
distintas salen resaltados. Elige otro sprint en el selector; **Leer de nuevo** vuelve a consultar Azure y Ripor.

```bash
npm run linky -- report hours [--sprint "Sprint 12"]
```

El informe solo lee: para corregir un día usa `azure hours` o `ripor preview --auto --date <día>`. Si eres admin,
la pestaña **Área** muestra a todas las personas por día y exporta un CSV para Excel.

## Recordatorios del registro diario

Un día está pendiente cuando es laborable y del mes en curso (sábados, domingos y festivos de Colombia no cuentan) y su
registro en Ripor está incompleto o las horas completadas en Azure no llegan a la jornada (8,5 h de lunes a jueves, 8 h el viernes).

- **En la web.** A la hora que elijas (por defecto 18:00, hora de Colombia, solo días laborables) Linky revisa tu día con
  tus conexiones. Si falta algo, al entrar ves una franja con el día pendiente y el botón **Registrar con Linky**, que abre
  el chat con el pedido ya escrito; lo registrado sigue pidiendo tu aprobación. La franja desaparece sola cuando el día
  queda completo. En **Recordatorios** (barra lateral) los activas, los apagas y cambias la hora.
- **En tu equipo (CLI o MCP).** `npm run linky -- reminders` (`linky_reminders`) devuelve los días pendientes y el texto
  del recordatorio. Solo lee. Para recibir el aviso cada tarde, programa esta orden desde la carpeta de Linky:

```powershell
# Windows (PowerShell, Pro o Enterprise; usa msg)
schtasks /Create /TN "LinkyRecordatorio" /SC WEEKLY /D MON,TUE,WED,THU,FRI /ST 18:00 /TR "powershell -NoProfile -Command \"Set-Location 'C:\ruta\linky'; msg $env:USERNAME (npm run --silent linky -- reminders | ConvertFrom-Json).texto\""
```

```bash
# Linux o macOS: crontab -e (en macOS, cambia notify-send por osascript -e 'display notification "'"$T"'" with title "Linky"')
0 18 * * 1-5 cd ~/linky && T=$(npm run --silent linky -- reminders | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).texto') && notify-send Linky "$T"
```

## Alertas

`npm run linky -- alerts` (o «¿tengo alertas?» en el chat) reúne:

- Ripor pendiente del día y del mes.
- Token de Azure por vencer o que dejó de funcionar.
- Tasks estancadas.
- Reglas del área sobre tu sprint que no se cumplen ([Reglas del área en Azure](#reglas-del-área-en-azure)).
- Eventos de Calendar sin clasificar.
- Navegadores de Linky huérfanos (`npm run linky -- cleanup` los cierra).

`npm run linky -- doctor` revisa cada conexión y dice el comando exacto que arregla cada problema.

## Reglas del área en Azure

El área revisa cada día tus Tasks del sprint en Azure. Linky cuida esas reglas en dos momentos:

- **Al escribir.** La vista previa de una Task (crearla, avanzarla, entregarla o moverle la entrega planeada) dice qué
  regla quedaría rota y cómo arreglarla. No deja aplicar inicio y entrega planeada en días distintos ni una entrega
  planeada fuera del sprint de la Task. Avisa, sin bloquear, si la fecha cae en fin de semana o festivo o si la HU
  padre tiene el código mal formado. Al entregar, registra la fecha de entrega real; al mover la entrega planeada, el
  inicio se mueve con ella.
- **Sobre el sprint.** `npm run linky -- report rules [--sprint "Sprint 12"]` (o «¿cumplo las reglas del área?» en el
  chat) lista cada regla con su estado y el arreglo de las que no se cumplen. Solo lee.

| Regla | Qué pide |
|---|---|
| E5 | Toda Task entregada tiene entrega planeada (Target Date) |
| A4 | Toda Task en Planeación o En Curso tiene entrega planeada |
| E8 | Cada día hábil ya pasado del sprint tiene al menos una entrega |
| A7 | Cada día hábil que falta del sprint tiene al menos una Task planeada |
| MISMO_DIA | Inicio y entrega planeada de cada Task el mismo día |
| TARGET_SPRINT | Entrega planeada en un día hábil del sprint de la Task |
| ENTREGA_REAL | Toda Task entregada tiene fecha de entrega real (si tu equipo usa ese campo) |
| CECO | HU titulada `HU_<consecutivo>_<TIPO>_<CECO>_<NOMBRE>`, con un solo centro de costo |

## Reglas de la jornada

| Día | Horas |
|---|---|
| Lunes a jueves | 8,5 h |
| Viernes | 8 h |
| Sábado, domingo y festivos de Colombia | No se exigen |

Linky reparte las horas de la jornada entre tus Tasks según tu actividad, descuenta las reuniones que confirmaste y
suma lo ya registrado en tus otras organizaciones de Azure. Solo cuentan las reuniones que tú marcaste como de trabajo
(`calendar confirm`); pausas y charlas generales no. Registras menos horas solo si lo pides para esa fecha.

## Preguntas frecuentes

**¿Linky escribe algo sin que yo lo apruebe?** En el modo Normal, solo lo simple y reversible; en
Acceso total, todo menos borrar. El modo lo eliges tú y cada escritura queda a la vista en el chat. Por MCP y CLI, nunca.

**¿Quién ve mis conversaciones y tokens?** Solo tú. Están cifrados por persona; el administrador gestiona cuentas y
consulta auditoría, no tu contenido ([ROLES-Y-PERMISOS.md](ROLES-Y-PERMISOS.md)).

**Mi token de Azure venció o falló.** Crea uno nuevo (Full access, 90 días) y conéctalo otra vez en **Conectores →
Azure DevOps**, o con `npm run linky -- azure connect --org <url>`.

**La propuesta de horas dice «Sin Calendar».** Linky no pudo leer tu Calendar: las reuniones cuentan 0 h. Haz
`google login` en tu equipo o conecta la dirección iCal en **Conectores → Google**, y pide la propuesta de nuevo.

**La ventana de `google login` no se cierra.** Google pidió confirmar tu identidad («Demuestra que eres tú»):
complétalo en esa ventana. Se cierra sola cuando Calendar carga con tu sesión.

**La web dice que Gmail y Google Chat funcionan solo desde Linky en tu equipo.** Es lo esperado en el servidor del
área: usan la sesión de Google del navegador de Linky. Calendar sí se conecta ahí con la dirección iCal.

**Calendar dice que la dirección iCal ya no funciona.** Se restableció en Google Calendar: copia la nueva y
conéctala otra vez.

**Olvidé mi contraseña o mi cuenta quedó bloqueada.** Pide a tu administrador una contraseña nueva o que desbloquee
tu cuenta; con la nueva entras y Linky te pide cambiarla. El bloqueo también vence solo.

**¿Puedo registrar un fin de semana o festivo?** Sí, si lo pides para esa fecha.

**¿Cómo borro mis datos?** Desde el menú de tu cuenta en la web (**Borrar mis datos**); qué se borra está en
[DATOS-SENSIBLES.md](DATOS-SENSIBLES.md).

**Algo no funciona.** Ejecuta `npm run linky -- doctor` (o escribe «estado» en el chat) y sigue el procedimiento de
[SOPORTE.md](SOPORTE.md).
