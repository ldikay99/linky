---
name: linky-azure-boards
description: Conexión, onboarding y registro diario en Azure Boards con el CLI de Linky (cualquier asistente de IA). HU, Tasks, día completo, horas reales.
---

# Linky — Azure Boards

**Autor:** Jonathan Contreras

Sirve con cualquier asistente que ejecute comandos (`npm run linky -- …`) o use el MCP de Linky (misma herramienta por
comando; tabla en `README.md`). Reglas comunes en `AGENTS.md`.

## Conexión (una vez por organización)

Una persona puede trabajar en varias organizaciones (la de su empresa y las de clientes o consorcios). Pregunta cuál
es la **principal**: es la de todos los comandos salvo que la persona indique otra.

```bash
npm run linky -- azure connect --org https://dev.azure.com/<org-principal> --primary   # PAT con entrada oculta (preferido)
npm run linky -- azure connect --org https://dev.azure.com/<otra-org>                  # PAT propio de esa organización
npm run linky -- azure login --org https://dev.azure.com/<org>                         # sin PAT: sesión web (ventana, una vez)
npm run linky -- azure orgs                                                            # estado, principal y vencimiento
npm run linky -- azure use --org https://dev.azure.com/<org>                           # cambiar la principal
```

- PAT: recomienda **Full access** y **90 días** (pasos en `docs/PERMISOS-PAT.md`). Un PAT vale para una organización.
- Vencimiento: no se pregunta. `azure connect` lo lee del correo de Azure (`azure expires --from-mail` lo relee) o se
  pasa con `--expires` si la persona lo sabe. `alerts` avisa 7 días antes.
- Si la persona pega el PAT en el chat, guárdalo con `azure connect` vía `LINKY_AZURE_PAT_INPUT` (nunca en archivos) y
  dile una vez que quedó en el historial; rotarlo es decisión suya.

## Perfil (`onboarding`)

Cada persona tiene su configuración: nunca copies valores de otra persona, de ejemplos ni del repo. Con la credencial
conectada, **propón** respuestas desde sus datos reales y **confírmalas**: proyecto y HU donde tiene Tasks, campos de
sus Tasks, quién crea sus HU (`System.CreatedBy`), su nombre en Azure. Lo que no se pueda leer se pregunta; si no
aplica, queda vacío.

`npm run linky -- onboarding --answers <json>` (ejemplo sintético: `examples/synthetic/onboarding.json`):

1. `organizationUrl` y `project` (nombre exacto; no se infiere).
2. `occupation` y `projectContext`: rol de la persona y de qué trata el proyecto, para redactar HU y Tasks.
3. `assignedDisplayName` (`System.AssignedTo`) separado del responsable: `responsibleTag` (`System.Tags`) y
   `responsibleMention` (mención en la descripción).
4. `huCreation` y `huRefine`: `user_or_ai_with_approval` o `leader_or_third_party_only`. Con la segunda, al trabajar se
   pide el ID de una HU existente; nunca se crea, clona ni mueve una HU, salvo en los proyectos donde activó «Puedo crear
   HU» (ver abajo). En la web del área no lo elige la persona: sale del rol que le asigna el admin (`usuario`, `lider` o
   `admin`) y de «Puedo crear HU».
5. `taskDelivery`, `taskClose`, `huClose`: quién entrega y quién cierra en su equipo (cierran líder y admin).
6. Horario: el texto "lun a vie 8:30–18 y viernes 8–17" se interpreta como lunes a jueves 08:30–18:00 y viernes
   08:00–17:00; confírmalo (`confirmScheduleInterpretation: true`). `lunchMinutes` se pregunta, no se inventa.
7. `scopeChoice`: `full_access` (el recomendado, con `fullAccessAcknowledged: true`) o `work_items_rw`. El vencimiento
   del PAT no se pregunta: el onboarding toma el que registró `azure connect` (ver `docs/RECORDATORIO-PAT.md`).
8. Opcional: `titleConvention`, `defaultTags`.

Sin `pat` en el JSON, usa el que guardó `azure connect`.

## Leer lo que hizo la persona

```bash
npm run linky -- azure activity --date YYYY-MM-DD           # organización principal
npm run linky -- azure activity --date YYYY-MM-DD --all     # todas las conectadas
```

Devuelve los work items que **la persona** cambió ese día (en la zona de la jornada, Colombia por defecto): título,
proyecto, estado, cambios de estado, horas completadas (`completedWorkDelta`), comentarios y URL. Es la fuente de la
descripción de Ripor y de lo que se registra: no se inventa trabajo.

## Buscar y gestionar

```bash
npm run linky -- azure projects                    # proyectos de todas sus organizaciones, con lo pendiente en cada uno
npm run linky -- azure board --org <url> --project "<p>" --sprint todos   # otro proyecto, completo
npm run linky -- azure board                       # el sprint: HU con sus Tasks y la carga de cada persona
npm run linky -- azure find --person "<correo>" --state abiertos
npm run linky -- azure find --team --state entregado --sprint actual   # lo de su equipo por cerrar (líder)
npm run linky -- azure item --id <n>               # todo lo lleno, Tasks, comentarios, PR y commits
npm run linky -- azure manage preview --actions '[{"accion":"clonar","ids":[<HU>],"sprint":"siguiente","con_tasks":true}]'
```

`azure manage` recibe una lista de acciones y las deja en una sola aprobación: crear HU con sus Tasks, clonar, refinar,
asignar, mover de sprint o de HU, entregar, cerrar, y crear, cambiar o borrar sprints. Cada acción lleva solo lo que cambia.

- Antes de refinar, clonar o cerrar, lee el item: lo que ya tiene decide qué falta.
- El preview dice exactamente qué queda en Azure. Los avisos (Tasks que se quedan abiertas, títulos repetidos, fechas fuera
  del sprint) se le cuentan a la persona antes de aplicar.
- Al mover o clonar a otro sprint, cada Task pasa al mismo día hábil del sprint nuevo. Con `dia` se fija otro.
- Lo obligatorio que nadie indicó sale de lo que el equipo repite; un texto que falte se pregunta, no se inventa.
- Cierres, asignaciones a otras personas y sprints son de líder, admin u owner. Crear y clonar HU, también de quien tiene
  «Puedo crear HU» en ese proyecto. A los demás se les ofrece enviarle la solicitud a su líder.

## HU con el formato del área

Un líder la pide para alguien de su equipo («créale a <correo> una HU de <tema> en el CECO <x>»), aunque esa persona nunca
haya entrado a Linky; quien tiene «Puedo crear HU», para sí. Varias HU (una lista pegada) son varias acciones `crear_hu` en
el mismo preview.

```bash
npm run linky -- azure manage preview --actions '[{"accion":"crear_hu","titulo":"<tema>","descripcion":"<qué se necesita>","ceco":"<CECO>","persona":"<correo>","servicio":"<parte del nombre de su Feature>"}]'
```

Con `ceco` (o `servicio`, `tipo`, `consecutivo`, o un título que ya trae el formato), `titulo` es el tema y lo demás sale de
las HU que el proyecto ya tiene en Azure (`agent/lib/azure/huArea.ts`); nada del área está escrito en el código:

- **Formato**: si la mayoría de sus HU se titulan `HU_<consecutivo>_<código de servicio>_<CECO>_<NOMBRE>`, la nueva
  también, con los mismos dígitos y el nombre en mayúsculas si así lo escriben.
- **Feature**: la del `servicio` (nombre o parte, sin tildes; con empate se pregunta) entre las abiertas de la carpeta de
  sprints del año; sin `servicio`, aquella donde la persona tiene la mitad o más de sus HU recientes, dicho en los avisos.
- **Código de servicio**: el que usan las HU de esa Feature (cada Feature usa uno). Si aún no tiene HU, `tipo`.
- **Consecutivo**: la HU del mismo tema (mismo código, CECO y nombre, sin el «- S<n>» del sprint) conserva su número; un
  tema nuevo lleva el siguiente al más alto de ese código en la carpeta de sprints del año, y otra HU nueva del mismo
  preview, el que sigue. En Azure los números se repiten entre temas distintos, así que va en avisos para que la persona lo
  confirme o fije otro (`consecutivo`).
- **Etiqueta del líder**: la que más llevan las HU de esa persona en ese servicio, luego sus HU, luego las del servicio y,
  sin ninguna, la que nombra a quien lleva la Feature; si no hay, la del líder que la pide. Es etiqueta de líder la del
  administrador o la que nombra a quien lleva una Feature o crea HU del proyecto. Se suman las que repite la mayoría de las
  HU del servicio, o de ese código y CECO (p. ej. el código de servicio o la del proyecto del cliente).
- **Sprint** actual, **área** y **campos obligatorios**: los que repiten las HU del servicio. Un texto obligatorio solo se
  hereda si es una marca corta que el equipo pone en temas distintos (p. ej. «Refinar!»); el contenido de otra HU no.
- **Persona**: se busca en Azure por correo o nombre; si no está, se dice. Para un líder, si sus HU llevan la etiqueta de
  otro líder, el preview lo dice y no la crea, salvo que pida que vaya con la suya.

Lo que no se pueda deducir (CECO, servicio, código, descripción u otro obligatorio) sale en `blockers`: se pregunta y se
repite el preview. Sin `ceco` en un proyecto con ese formato, la HU no se bloquea y el aviso explica cómo se arma.
Pendiente: el work item de revisión por pares (cada persona tiene un par) no se crea todavía.

## «Puedo crear HU»

Quien en Azure sí puede crear sus HU en un proyecto lo activa por proyecto y desde ahí crea, clona y refina sus HU sin
pasar por el líder (siempre con preview y aprobación, el estilo aprobado y los campos de `azure fields`).

```bash
npm run linky -- azure hu-permission --on --project "<proyecto>"   # lo comprueba en Azure sin crear nada y lo activa
npm run linky -- azure hu-permission                               # dónde está activo
npm run linky -- azure hu-permission --off --project "<proyecto>"  # lo quita
```

- La comprobación valida una HU con `validateOnly=true` (su token, los campos obligatorios que su equipo llena): Azure
  revisa permisos y reglas y no guarda nada. Si no se puede, dice por qué (`sin_permiso`, `campo_obligatorio`…) y se
  ofrece pedírsela al líder.
- Es configuración propia: no escribe en Azure ni pide aprobación; se le confirma a la persona lo que quedó.
- Si Azure luego niega crear una HU ahí, la salida trae `permisoHuRetirado`: el permiso se quita y se ofrece pedírsela al
  líder.
- En la web lo activan la persona, su líder (a su equipo) o un admin ([ROLES-Y-PERMISOS](../../docs/ROLES-Y-PERMISOS.md#puedo-crear-hu)).

## Dónde colgar las Tasks

```bash
npm run linky -- azure hus      # HU abiertas de sus sprints, con cuántas Tasks suyas y quién la creó
```

Un líder o un admin puede crear la HU o la Task para alguien de su equipo: la actividad lleva `System.AssignedTo` con el
correo de esa persona y la etiqueta del equipo. `azure team` dice quién lo etiqueta y con qué trabajo abierto.

Toda Task va bajo una HU. Elige la HU por el tema del trabajo (repo, componente, Tasks previas de la persona en esa HU)
y **confírmala**. Copia el estilo de título de sus Tasks anteriores, sin fechas.

## Pedir una HU nueva

Si la persona no crea HU en ese proyecto, se le pide al responsable por chat, con borrador y aprobación:

1. Valida el código de proyecto (CECO): `npm run linky -- azure ceco --topic "<tema>" [--internal]`. El título lleva
   **un solo** código: `HU_<consecutivo>_<TIPO>_<CECO>_<NOMBRE>`. Producto propio del área (Linky, Vera: no son de
   ningún cliente) usa el código del proyecto de Azure del equipo (el prefijo numérico de su nombre, con `--internal`);
   el CECO de cliente solo va si la HU es para ese cliente y se ve en sus HU previas con ese código. La salida explica de
   dónde sale el código, ignora las HU previas con código repetido (`_242_242_`) o dudoso y propone el título
   corregido. Confírmalo con la persona. Al crear una HU, Linky bloquea el doble código y avisa si el CECO no cuadra.
2. Título que diga **qué se desarrolla**, en el formato de ese responsable (sus HU y su chat).
3. Mensaje corto en el tono de la persona: sprint, código, título propuesto y evidencia (PRs, repos). Valida en Azure
   las fechas del sprint antes de mencionarlas.
4. Muéstralo y envíalo solo con su aprobación (`chat draft --to <url>` → `chat send`).

## Cómo redactar HU y Tasks

Linky lo usan áreas de todo tipo (desarrollo, datos, QA, soporte, comercial, talento humano…): no asumas que la
persona programa. **Primero copia el estilo real** de su equipo (sus HU y Tasks, la HU padre y sus Tasks hermanas);
las plantillas de abajo son el respaldo cuando no hay referencia.

Antes de crear o refinar, revisa cada campo que el equipo llena:

```bash
npm run linky -- azure fields --type Task --parent <HU>            # hermanas de la misma HU como referencia
npm run linky -- azure fields --type "User Story" --like <id,id>   # HU parecidas ya refinadas
```

Muestra cada campo (obligatorio o no), sus valores permitidos, cuántas referencias lo traen y un ejemplo. Propón un
valor para cada uno desde el trabajo real; lo que no se sepa, pregúntalo. Los ejemplos enseñan el formato, no se
copian.

**Estilo aprobado:**

1. `npm run linky -- azure style`: si hay estilo aprobado, úsalo.
2. Si no hay, antes de la primera HU o Task propón el formato (título y descripción) con un ejemplo real de su
   trabajo y pregunta si así está bien.
3. Con su aprobación: `azure style --kind task --title "<formato>" --description "<formato>" --example "<ejemplo>"`
   (igual con `--kind hu`; `--mention "<nombre o correo>"` si su equipo menciona a un responsable). Si la persona
   corrige un texto después, actualiza el estilo.

Plantillas de respaldo (los `<valores>` salen de datos reales):

```text
HU
Título:       <CÓDIGO>_<QUÉ SE LOGRA, concreto>        # código validado con azure ceco
Descripción:  Como <rol que se beneficia>, necesito <qué> para <para qué>.
              Contexto: <situación o problema, 1–2 líneas>.
Criterios de aceptación: - <resultado verificable>  - <resultado verificable>
Evidencia esperada: <informe, documento, tablero, PR, acta…>

Task
Título:       <Verbo en infinitivo> <objeto concreto> - <componente, cliente o frente>
Descripción:  <qué se hizo o se hará, 1–2 frases>. Evidencia: <enlace o entregable>.
Horas:        estimación = real si ya está hecha; completado = horas reales
```

Ejemplos ilustrativos: `<código>_TABLERO DE SEGUIMIENTO DE PQRS POR CANAL`; "Ejecutar pruebas de regresión del flujo
de pagos - QA"; "Consolidar novedades de nómina de la quincena - Talento Humano".

Refinar (solo si su política lo permite) es aclarar sin cambiar el alcance: título que diga qué se logra, criterios
verificables, sin fechas ni relleno, con preview antes/después y aprobación.

## Una Task: crearla y avanzarla (`azure task`)

Herramientas MCP: `azure_task_preview` → `azure_task_apply` (`approved: true` solo tras el "sí") →
`azure_task_reconcile` si el apply quedó incierto.

```bash
# Task nueva bajo una HU existente
npm run linky -- azure task preview --parent <HU> --title "<título>" --description "<qué se hizo o se hará>" \
  [--activity …] [--subactivity …] [--estimate h] [--completed h] [--start-date YYYY-MM-DD] [--tags "a;b"] \
  [--assigned-to …] [--field Ref=valor]… [--like <id,id>] [--mention …] [--state planeado|en_curso|entregado|"<nombre>"]

# La entrega planeada (Target Date) se llena siempre: por defecto el día de inicio a las 17:00; con --target, la Task empieza ese día
npm run linky -- azure task preview --parent <HU> --title "<título>" --description "…" --target YYYY-MM-DD

# Estado, horas y evidencias de una Task
npm run linky -- azure task preview --id <Task> --state en_curso
npm run linky -- azure task preview --id <Task> --state entregado --hours 2,5 --evidence "…" --commit <url> --image captura.png

npm run linky -- azure task apply --approve --snapshot <hash>      # tras el "sí"
npm run linky -- azure task reconcile                              # solo si el apply quedó incierto
```

Crear:

- La HU debe existir, ser HU y estar abierta. Sin estilo de Task aprobado, el preview se bloquea.
- Campos: Iteración y Área de la HU; `taskFieldDefaults` y etiquetas del perfil; en listas de valores (Activity,
  SubActividad…), el más usado por sus Tasks hermanas; fecha de inicio = día del trabajo (`--date`); asignada a la
  persona. Lo que indique la persona manda.
- Un obligatorio sin valor bloquea; un campo que las hermanas suelen llenar y queda vacío sale en `avisos`. Pregunta
  ambos. Cada campo del preview dice de dónde salió (`origen`).
- La mención va al final de la descripción: mención real de Azure si el usuario existe en la organización; si no,
  texto, y el preview lo avisa.
- La Target Date (entrega planeada) se escribe siempre, por defecto el día de inicio a las 17:00 de Colombia, o la de
  `--target` (y el inicio va ese mismo día). El preview la muestra y avisa si inicio o entrega caen en fin de semana o
  festivo. Sin ella el área no puede cerrar la Task.
- `--state` la pasa a ese estado justo después de crearla; `entregado` también llena la fecha de entrega real.

Avanzar (`--id`):

- Estados: planeado, en curso, entregado (o el nombre exacto del proceso). Cerrar (`cerrado`) solo con rol líder, admin u owner.
- `--completed` fija el total de horas completadas; `--hours` suma. El preview muestra `antes → después`.
- Al pasar a entregado se llena la fecha de entrega real del proceso (`--delivery-date`, por defecto el día del
  trabajo; nunca futura). Si `taskDelivery` es del líder o de un tercero, se bloquea.
- Si la Task no tiene Target Date, el preview lo dice y al avanzarla de estado se completa con el día de su inicio (o
  `--target`): sin ella el área no puede cerrarla. Si la entrega planeada cambia, el inicio se mueve al mismo día.
- La evidencia se agrega al final de la descripción; `--comment` va al historial.

Evidencias: `--evidence` (texto), `--link` y `--commit` (enlaces) e `--image` (png, jpg, webp o gif dentro del límite
del perfil; mp4, mov o webm, y documentos pdf, docx, xlsx, pptx, doc, xls, ppt, odt, ods, odp o csv, de hasta 60 MB, que es lo
que recibe Azure). Cada una se sube como adjunto: las imágenes se ven en la descripción y los videos y documentos quedan con su
enlace. Un documento cuyo contenido no es lo que dice su extensión, o un formato con macros, se bloquea en el preview.

Reglas del área en el preview (`Regla del área <código>: … Arreglo: …`), antes de aplicar:

- **Bloquean** (la persona lo corrige en el mismo comando): `MISMO_DIA`, `--start-date` y `--target` en días distintos;
  `TARGET_SPRINT`, entrega planeada fuera del sprint de la Task (el arreglo da los días del sprint o la iteración de ese
  día con `--field "System.IterationPath=…"`).
- **Avisan**: entrega planeada en fin de semana o festivo (la persona pudo trabajarlo), HU padre con código mal formado
  (`CECO`, con el título corregido; la Task se registra igual), Task ya entregada sin fecha de entrega real
  (`E2`, arreglo `--delivery-date`) o con inicio y entrega en días distintos que el cambio no toca.

El apply se rechaza sin escribir si el preview se editó, si la huella no es la aprobada, si hay `blockers`, si un
adjunto cambió o si la Task cambió en Azure después del preview. Repetir un apply hecho no duplica.

## Reglas del área sobre el sprint y arreglo en lote

`linky_alerts` y `linky_doctor` revisan el sprint actual de la persona (fechas de la iteración en Azure) con los
códigos que reporta el área, cada uno con su arreglo. `npm run linky -- report rules [--sprint …]` (`report_rules`) da
el estado de cada regla (cumple, no cumple, no aplica, sin leer), lo afectado y el arreglo; solo lee.

- Entregadas que no se pueden cerrar: **E1** sin evidencia (enlace, imagen o línea «Artefactos» en un comentario o la
  descripción; arreglo `azure task preview --id <Task> --link … | --image … | --evidence "Artefactos: …"`, nunca
  inventada), **E2** sin fecha de entrega real u horas reales (`--delivery-date <día real> --completed <h>`), **E5** sin
  Target Date (`azure task target --sprint`), **E7** sin la etiqueta de un líder del área (`azure manage preview`).
- En Planeación o En Curso: **A1** vencida, **A3** inicio pasado y sigue en planeación, **A4** sin inicio o entrega
  planeada (`azure task target --sprint`), **A5** con entrega real sin estar entregada, **A8** sin sprint
  (`azure manage preview` con la acción mover), y **E7**.
- **E8**: días hábiles ya pasados del sprint sin ninguna entrega, y entregas pasadas a Entregado después de su día. No se
  inventa: si ese día se entregó una Task, se registra su entrega real con
  `azure task preview --id <Task> --state entregado --delivery-date <día>`. Un día está al día si ese día algo pasó a Entregado;
  si no, y hay entregas reales de ese día, sale «tarde» una vez, con la primera. **E10** (informativa): Tasks que siguen
  en Entregado con la entrega real en otro día que el de su paso a Entregado.
- **A7**: días hábiles que faltan del sprint sin ninguna Task con Target Date ese día. Se planea con `--target` al
  crear la Task o moviendo la entrega de una existente con `azure task target --sprint --set <id>=<YYYY-MM-DD>`.
- **MISMO_DIA**: Tasks con inicio y entrega planeada en días distintos. Arreglo: `azure task target --sprint`.
- **TARGET_SPRINT**: entrega planeada fuera del sprint o en día no hábil. Arreglo: `azure task target --sprint --set <id>=<día>`.
- Días hábiles: lunes a viernes sin festivos de Colombia.
- **CECO**: HU con código mal formado (dos códigos seguidos) o centro de costo que no corresponde; propone el título
  corregido. Corregirlo en Azure requiere que su política permita refinar HU; si no, se pide al responsable.
- Líder y admin: `npm run linky -- report team-review` (`report_team_review`) da la «Revisión Azure» de todo el equipo con
  el texto de cada mensaje para Chat. Solo lectura: no se publica ni se corrige nada por la persona revisada.

```bash
npm run linky -- azure task target --sprint [--set id=YYYY-MM-DD,id=YYYY-MM-DD]       # vista previa (no escribe)
npm run linky -- azure task target --sprint --approve --snapshot <hash>              # tras el "sí"
```

Herramientas MCP: `azure_task_target` (vista previa) → `azure_task_target_apply` (`approved: true` solo tras el "sí").
Pone la Target Date que falta (por defecto el día de inicio de cada Task a las 17:00) en las Tasks del sprint y deja el
inicio el mismo día (también en las que ya tenían entrega planeada); con `--set` fija otra por Task. Una fecha de
`--set` fuera del sprint bloquea; una por defecto fuera del sprint se omite con aviso. El apply revalida la huella y
la revisión de cada Task y no repite lo ya aplicado.

## El día completo (`plan` → `preview` → `apply`)

Varias HU y Tasks del día en un solo preview, a partir del JSON del día:

```json
{
  "date": "YYYY-MM-DD",
  "partialDay": false,
  "activities": [
    { "id": "a1", "kind": "done", "title": "<Verbo> <objeto> - <frente>", "shortDescription": "<qué se hizo, sin fechas>",
      "parentHuId": 4100, "workItemType": "Task", "minutesSpent": 120, "evidenceLinks": ["https://…"], "evidenceImages": [] },
    { "id": "a2", "kind": "done", "title": "…", "shortDescription": "…", "workItemId": 4103, "minutesSpent": 60 }
  ]
}
```

- `workItemId` actualiza un item; sin él se crea bajo `parentHuId`. `minutesSpent`: minutos reales;
  `minutesEstimate`: estimación. `fields` fija campos del proceso (`System.Description` en HTML, un comentario con
  mención en `System.History`); `stateOnly: true` solo cambia el estado. `meetingOrCallLinks`: Meet, grabación o
  notas de una reunión.
- Al actualizar, Linky **suma** las horas del día a las de la Task, no toca la descripción (salvo `System.Description`
  explícita) y deja el resumen y la evidencia como comentario.
- Al crear, hereda Iteración y Área de la HU y resuelve los campos obligatorios como en `azure task`.
- `partialDay: true` cuando la persona registra solo parte del día: los huecos se avisan y no bloquean. Sin él, la
  cobertura de la jornada se valida y los huecos se preguntan; nunca se rellenan.

| Paso | Herramienta MCP | CLI |
|---|---|---|
| Plan (sin escribir) | `azure_day_plan` `{ day }` | `npm run linky -- plan --day <json>` |
| Preview | `azure_day_preview` `{ day, intents?, allow_hu_create? }` | `npm run linky -- preview --day <json> [--intents '{"a1":"entregado"}'] [--allow-hu-create]` |
| Aplicar (tras el "sí") | `azure_day_apply` `{ snapshot, approved_by, approved: true }` | `npm run linky -- apply --approve --by <quien> --snapshot <hash>` |
| Si quedó incierto | `azure_day_reconcile` `{ key }` | `npm run linky -- reconcile --key <clientKey>` |
| Borradores de mensajes | `azure_day_drafts` `{ day }` | `npm run linky -- drafts --day <json>` |

En el CLI, `--day-json '<json>'` reemplaza al archivo. El preview devuelve `humanSummary` (muéstraselo a la persona) y
`snapshotHash`; `apply` usa el último preview. `intents` por actividad: `planeado`, `en_curso` o `entregado`. Linky no
cierra work items (lo hace el líder del equipo): un intent `cerrado` es un error con el comando para pedir `entregado`.

## Horas reales

```bash
npm run linky -- azure hours --date YYYY-MM-DD [--set 558412=2,558413=1,5] [--meetings-task <id>]
npm run linky -- azure hours --apply --approve --snapshot <hash>    # tras el "sí"
```

Pendiente = jornada − horas ya registradas ese día en Azure − reuniones **confirmadas**. Se reparte en cuartos de hora
solo entre las Tasks que la persona tocó ese día (cambios de estado, comentarios, commits `AB#`); si no hay, pregunta.
Las reuniones confirmadas van a la Task que indique la persona (`--meetings-task`). El apply revalida la Task y no
duplica.

## Eliminar

Solo si la persona lo pide: `npm run linky -- azure delete --id <n>` (`azure_delete` `{ id }`) muestra qué es y su
`snapshotHash`; tras su confirmación, `--approve --snapshot <hash>` (`{ id, snapshot, approved: true }`) lo envía a la
papelera de Azure (recuperable). Si el work item cambió desde el preview, se rechaza: muestra el preview de nuevo.

## Reglas de Azure

- Estados: planeación, en curso, entregado. Linky no cierra (Closed, Completed, Cerrado).
- Estimación (`OriginalEstimate`) y horas reales (`CompletedWork`) separadas. El margen de estimación
  (`planningMarginPercent`) solo aplica a trabajo futuro con aprobación; nunca infla horas ya hechas.
- Sin fechas en títulos ni descripciones: Linky lo valida, y su marcador de reconciliación no lleva fechas.
- Los campos de cada proceso se leen en ejecución (`docs/REFERENCIA-AZURE.md`); no afirmes valores que no leíste.
