# Arquitectura de Linky

Todo pasa por el CLI de Linky (`agent/lib/cli/main.ts`). El servidor MCP y la web no hablan con Azure, Ripor ni
Google: ejecutan el CLI en procesos hijos ya calientes, con tiempo máximo, y matan su árbol de procesos si se vence o se cancela
([cómo](#procesos-calientes)).

## Componentes

```mermaid
flowchart TB
  persona(["Persona"])

  subgraph asistente["Asistente de IA de la persona"]
    ia["Asistente de IA"]
    skills["Reglas y skills<br>AGENTS.md · skills/*/SKILL.md"]
    mcp["Servidor MCP<br>agent/lib/mcp · stdio"]
  end

  subgraph web["Interfaz web · web/"]
    cliente["Cliente React + Vite<br>web/client · tarjetas Permitir / No permitir"]
    fastify["Servidor Fastify<br>web/server"]
    auth["Sesiones y roles<br>security/auth.ts · admin.ts"]
    motor["Motor de chat y memoria<br>chat/engine.ts · memory/"]
    aprob["Herramientas y aprobaciones<br>linky/tools.ts · linky/ripor.ts"]
    informe["Informe de horas, solo lectura<br>reports.ts · linky/hoursReport.ts"]
    recordatorios["Recordatorios del registro diario<br>reminders/ · planificador con el servidor"]
    trabajo["Mensajes, automatizaciones y avisos<br>work/ · reloj de 15 s · /api/live"]
    proveedor["Proveedores de IA<br>AI SDK · panel del admin o LINKY_AI_PROVIDER"]
    files["Adjuntos cifrados en disco<br>files/files.ts · documents/"]
    store[("Store: SQLite o PostgreSQL<br>store/ · migraciones")]
    keyring["Cifrado AES-256-GCM<br>claves por persona (HKDF)"]
  end

  cli["CLI de Linky<br>agent/lib/cli/main.ts"]
  servsec["Servicio de secretos con auditoría<br>agent/lib/security/secretStore.ts"]
  datos[("Directorio de datos ~/.linky<br>perfil, previews, journals,<br>registro de accesos a secretos")]
  secretos[("Llavero del sistema<br>o bóveda vault.json")]
  nav["Navegador de Linky<br>Playwright · browser-profiles/linky"]

  subgraph servicios["Servicios"]
    azure["Azure DevOps<br>REST con PAT"]
    ripor["Ripor<br>HTTP con cookies"]
    google["Google Calendar · Gmail · Chat · Drive"]
    git["Repos git locales"]
  end

  persona --> ia
  persona --> cliente
  ia -.->|lee| skills
  ia -->|herramientas MCP| mcp
  ia -->|npm run linky| cli
  mcp -->|proceso hijo| cli
  cliente -->|"HTTP(S) · SSE"| fastify
  fastify --> auth
  fastify --> motor
  fastify --> files
  motor --> proveedor
  motor -.->|"instrucciones del modelo"| skills
  motor --> aprob
  fastify --> informe
  aprob -->|"proceso hijo por persona"| cli
  informe -->|"report hours: proceso hijo por persona"| cli
  recordatorios -->|"reminders (solo lectura), proceso hijo por persona"| cli
  recordatorios --> store
  fastify --> recordatorios
  fastify --> trabajo
  trabajo -->|"Azure: find y manage, proceso hijo por persona"| cli
  trabajo -->|"pedidos: turno de chat"| motor
  trabajo --> store
  trabajo -.->|"SSE /api/live"| cliente
  auth --> store
  motor --> store
  aprob -->|"approvals cifradas"| store
  files --> store
  keyring --- store
  keyring --- files
  keyring -.->|"LINKY_VAULT_KEY por persona"| cli
  cli --> datos
  cli --> servsec
  servsec --> secretos
  servsec -.->|"accesos: CLI y MCP"| datos
  servsec -.->|"accesos: web"| store
  cli --> azure
  cli --> ripor
  cli --> git
  cli --> nav
  nav -->|sin ventana| google
  cli -.->|"dirección iCal"| google
  nav -.->|"ripor login"| ripor
  nav -.->|"azure login"| azure
```

- **CLI y MCP** tienen la misma superficie: cada comando de `agent/lib/cli/commands.ts` tiene herramienta en
  `agent/lib/mcp/tools.ts` o una razón en `CLI_ONLY` (inicio de sesión o configuración). El servidor MCP valida los
  parámetros contra el esquema de cada herramienta, los pasa como `--opcion=valor` y ejecuta de a una las
  herramientas que usan el navegador.
- **La web** usa las mismas herramientas del MCP más las suyas (`web/server/linky/tools.ts`) y arma las
  instrucciones del modelo con las reglas estrictas de `AGENTS.md` (`web/server/ai/system.ts`) y, según lo que pide la persona, las
  secciones de `AGENTS.md` y de las skills que hacen falta (`web/server/ai/select.ts`).
- **El informe de horas** (`report hours`) lee, para un sprint, las horas completadas en Azure por día (historial de
  cambios de las Tasks de la persona), las reportadas en Ripor y la jornada, y marca los días que faltan o no cuadran.
  En la web cada persona lo corre con su propio espacio; para el área, el servidor lo corre una vez por persona activa
  (de a tres, con el resultado guardado 5 minutos) y solo el admin ve el resultado de todas. No escribe en Azure ni en
  Ripor.
- **Las reglas del área** (`AREA_RULES` en `sprintRules.ts`, con los códigos del área: E1, E2, E5, E7, E8, E10, A1,
  A3, A4, A5, A7, A8, y las propias MISMO_DIA, TARGET_SPRINT y CECO) se evalúan en tres puntos. Al escribir, los
  previews de Tasks (`azure task preview`, `azure task target`, `preview` del día) bloquean lo que dejaría la Task mal
  con certeza (inicio y entrega planeada en días distintos, entrega planeada fuera de su sprint) y avisan lo que puede
  ser legítimo (día no hábil, HU padre con código mal formado, entregada sin entrega real). Sobre el sprint de la
  persona, `sprintRules.ts` (problemas por Task con `taskIssues`, días con `deliveryDays`), `taskEvidence.ts` (E1:
  enlace, imagen o línea «Artefactos» en un comentario o la descripción) y `cecoHus.ts` alimentan `alerts`, `doctor` y
  `report rules`. Sobre todo el equipo, `teamReview.ts` arma la «Revisión Azure» (`report team-review`): personas del
  área (Tasks con etiqueta de líder en 60 días, el equipo de Azure del proyecto del área y las que se indiquen), sus
  Tasks en el sprint actual de cada proyecto y las que no tienen sprint, en unas pocas WIQL y lecturas de 200 en 200,
  con los comentarios solo de las entregadas y el resultado guardado 5 minutos en `~/.linky/cache/revision-equipo/`.
  Una revisión pasada consulta Azure en ese momento (`ASOF` en WIQL, `asOf` en las lecturas en lote y comentarios
  hasta el corte).
  Devuelve el texto exacto de cada mensaje; publicarlo es aparte (`TeamReviewPublisher`). Las etiquetas de líder
  válidas (E7) las define el admin en la web y llegan a cada persona en `LINKY_ACCESS`.
- **El navegador de Linky** es un perfil propio de Chrome o Edge (`~/.linky/browser-profiles/linky`), uno a la vez.
  Los inicios de sesión abren una ventana una vez; Calendar, Gmail, Chat y la renovación de Ripor corren sin ventana.
  Cada cuenta de Google adicional tiene su propio perfil al lado (`google-<id>`), que solo usan las lecturas de Calendar y Gmail.
  En el servidor del área nunca se abre (`LINKY_NO_BROWSER`): Ripor usa la sesión que entrega la persona desde ripor.co, y Google la
  cuenta conectada con «Continuar con Google», el [Puente de Linky](PUENTE-DE-GOOGLE.md) (Calendar, correos y hojas) o la
  dirección iCal de Calendar; Google Chat, el enlace del espacio.
  `azure login` abre una ventana efímera, sin perfil, y guarda solo la cookie de Azure. Azure y Ripor se escriben por
  petición directa, no por el navegador.

## Flujo de datos de un día

1. **Leer.** `day` reúne en una llamada la actividad de Azure (REST), las reuniones de Calendar y los correos
   (navegador sin ventana), los reportes de Ripor (HTTP), los commits y PRs (git y REST) y los borradores de chat.
   Lo que no carga queda en `fuentes` y `errores`; el resto sale igual.
2. **Proponer.** `ripor suggest` arma descripción, evidencia y horas desde Azure; `azure hours` reparte las horas
   pendientes entre las Tasks del día y las reuniones confirmadas; `plan --day` valida el JSON del día contra la
   jornada del perfil.
3. **Preview.** Cada escritura se arma completa, se guarda en `~/.linky/last-*.json` (permisos `0600`) y se firma
   con un hash SHA-256 (`snapshotHash`).
4. **Aprobar y aplicar.** Con el "sí" de la persona, apply recibe ese hash, revalida reglas y estado del destino,
   registra la operación como pendiente, escribe y verifica.
5. **Reconciliar.** Si la red falla durante la escritura o la verificación no cuadra, la operación queda incierta y
   bloquea su repetición hasta revisarla.

## Escrituras

```mermaid
sequenceDiagram
  actor P as Persona
  participant A as Asistente o web
  participant C as CLI de Linky
  participant D as Azure, Ripor o Chat

  A->>C: preview
  C->>D: lee el estado actual
  C-->>A: preview con snapshotHash, guardado en un archivo
  A->>P: muestra el preview
  P->>A: "sí" o botón Permitir
  A->>C: apply --approve --snapshot hash
  C->>C: revalida reglas y que el hash coincida
  C->>C: registro de la operación en pending
  C->>D: escribe
  C->>D: verifica el resultado
  alt cuadra
    C-->>A: ok
  else falla la red o no cuadra
    C-->>A: incierta: bloquea repetir esa operación
    A->>C: reconcilia antes de repetir
  end
```

| Destino | Preview | Aplicar | Registro | Si queda incierta |
|---|---|---|---|---|
| Azure, día completo | `preview --day` | `apply` | `idempotency.json`, por operación | `reconcile --key` |
| Azure, una Task | `azure task preview` | `azure task apply` | `idempotency.json` | `azure task reconcile` |
| Azure, horas | `azure hours` | `azure hours --apply` | `idempotency.json` | Revisar la Task en Azure |
| Azure, papelera | `azure delete --id` | `azure delete --id --approve --snapshot <hash>` | — | Revisar la papelera en Azure |
| Ripor | `ripor preview`, `ripor delete-preview` | `ripor apply` (`--delete-confirmed` para borrar) | `ripor-journal.json`; una entrada incierta bloquea todo Ripor | `ripor reconcile` |
| Google Chat | `chat draft` | `chat send` | `chat-sent.json`, por borrador | `chat reconcile` (con el enlace del espacio, la persona mira y lo dice: `--seen yes|no`) |
| Hojas de cálculo y Excel en Drive (web) | `hoja_preparar` | `hoja_aplicar` | `google_tasks`, por cambio | El puente la revisa sin escribir (el Excel, por su md5 en Drive); si no se sabe, la persona lo confirma en Conectores |

Las escrituras de Azure llevan la revisión leída en el preview: si el work item cambió entretanto, Azure las rechaza.
`azure task apply` también compara la huella de cada adjunto (imagen, video o documento).

### Aprobación en la web

El modelo solo solicita la escritura: la herramienta de aplicar no tiene ejecución propia (`APPROVALS` en
`web/server/linky/tools.ts`). La solicitud corta el turno, queda en `approvals` (cifrada) y la interfaz muestra una
tarjeta **Permitir / No permitir** con el preview vigente de la conversación y su huella.

```mermaid
sequenceDiagram
  actor P as Persona
  participant UI as Interfaz
  participant S as Servidor web
  participant M as Modelo
  participant C as CLI de Linky
  participant D as Azure o Ripor

  P->>UI: "Registra mi día"
  UI->>S: POST /api/chat
  S->>M: turno con herramientas
  M->>S: azure_hours / ripor_preview
  S->>C: preview (proceso hijo de la persona)
  C->>D: lee
  C-->>S: preview + snapshotHash
  Note over S: guarda el preview en la conversación<br>(Ripor: archivo propio con id)
  M->>S: azure_hours_apply / ripor_apply
  S->>S: ¿el modo de la persona lo pregunta? (permissions.ts)
  opt pide permiso
    S-->>UI: tarjeta de permiso (approvals: pending)
    P->>UI: Permitir
    UI->>S: approval + id de la tarjeta
  end
  S->>S: ¿el preview vigente es el que mostró la tarjeta?
  alt sí
    S->>C: apply --approve --snapshot hash
    C->>D: escribe y verifica
    C-->>S: resultado
    S-->>UI: aprobado y aplicado (o resultado incierto)
  else cambió, no hay preview o ya se aplicó
    S-->>UI: no se aplicó: pide un preview nuevo
  end
```

- Un preview nuevo, uno con bloqueos o uno que falla dejan sin efecto los anteriores de la misma escritura.
- Ripor (`web/server/linky/ripor.ts`): cada preview va a un archivo propio en `scratch/` de la persona y se aplica ese
  archivo con su hash. Aplicado o incierto, se consume: una segunda aprobación no escribe dos veces. Las escrituras de
  Ripor de una persona van de a una.
- Una escritura aprobada corre hasta el final aunque se cierre la pestaña o se pulse Detener.
- Cada Task tiene su archivo de preview en `scratch/`: varios permisos de Tasks distintas pueden esperar a la vez y cada uno
  aplica el suyo. Otro preview de la misma Task reemplaza el permiso anterior.
- Si la persona escribe con un permiso pendiente, la llamada del modelo recibe «pendiente» (`chat/pending.ts`) y el turno
  sigue; su decisión llega después como aviso de la interfaz.
- Cada permiso dado, negado, reemplazado o aplicado sin preguntar queda en la auditoría.

## Uso responsable

Linky atiende cualquier tema de trabajo. Lo demás se frena antes de gastar el modelo principal (`web/server/uso/`).

```mermaid
flowchart TB
  msg["Mensaje"] --> tope{"¿Le queda consumo hoy?"}
  tope -->|no| para["Lo dice y termina"]
  tope -->|sí| rev["Revisión corta:<br>¿de qué trata?"]
  rev -->|ajeno o dañino| no["Respuesta fija y breve"]
  rev -->|alguien en riesgo| cerca["Respuesta de acompañamiento"]
  rev -->|"trabajo, duda o sin respuesta"| adj["Lee los adjuntos"]
  adj --> modelo["Modelo principal"]
  modelo -->|quiere escribir| sal{"Revisión del texto final"}
  sal -->|dañino| nada["No se escribe"]
  sal -->|bien| permiso["Permiso según el modo"]
  sal -->|no contestó| pregunta["Pide permiso aunque el modo no lo pida"]
```

- **Revisión del pedido (`revision.ts`).** Una llamada sin herramientas al mismo proveedor, que contesta una categoría: trabajo, ajeno,
  dañino o riesgo. Ve el mensaje, los cuatro anteriores recortados, los nombres de los archivos y, si el mensaje dice poco, un
  trozo de su texto. Lo que viene en base64 o hexadecimal lo lee también en claro. Ante la duda, es trabajo. El mismo
  pedido no se revisa dos veces.
- **Lo revisado no dicta la respuesta.** Va entre marcas con una clave al azar de cada consulta, que quien lo escribió no conoce ni puede
  cerrar. La respuesta solo vale en su formato exacto: la clave de esa consulta y una sola categoría. Si no cumple, o da justo la categoría que
  el mensaje pedía contestar, es **dudosa**: no frena a nadie, el asistente sigue con sus reglas, lo que se iba a escribir solo pide permiso,
  un mensaje sin tarjeta no se envía y queda en el registro como «Revisión dudosa». La revisión de lo que sale usa la misma forma.
- **Lo que se frena** queda en el chat de la persona, pero no entra al historial del modelo ni a la memoria. Si alguien da a entender
  que puede hacerse daño, recibe una respuesta cálida con a quién acudir, y eso no se registra.
- **Revisión de lo que sale (`salientes.ts`).** El texto completo de la vista previa, antes de escribir en Azure, Ripor, Google Chat, hojas,
  mensajes y documentos, también en Acceso total y en las automatizaciones. Se guarda la huella: el mismo texto se revisa una
  vez. Uno de más de 12.000 caracteres se lee por tramos repartidos. Cuenta todo lo que otra
  persona puede leer (`legible.ts`): también atributos, comentarios, enlaces, notas del orador, textos alternativos y nombres de archivos, columnas
  y hojas, sin entidades ni letras partidas o invisibles. Horas, fechas y borrados no llevan texto y no se revisan.
  Los mensajes que una persona escribe a mano en **Mensajes** no se mandan al proveedor: solo los leen las dos personas.
- **Si una revisión no contesta** (6 s para el pedido, 12 s para un texto), la conversación sigue, como con una dudosa: una escritura que se
  iba a aplicar sola pide permiso; un mensaje que sale sin tarjeta no se envía. Con el clic de la persona, se escribe. Queda en el registro como
  «Siguió sin revisar», una vez cada 10 minutos.
- **Identidad y recuerdos.** Las instrucciones fijan primero quién es Linky. Un recuerdo que quiera cambiarlo, o cambiar sus reglas,
  permisos o temas, no se guarda; si ya existía, no viaja al modelo y en **Memoria** aparece marcado.
- **Información, no instrucciones (`datos.ts`).** Cada resultado de herramienta llega al modelo con una marca que lo dice, y cada archivo, dentro
  de un bloque con un id que quien lo escribió no conoce.
- **Topes (`topes.ts`).** Consumo por persona y día, llamadas por mensaje, tokens por respuesta, texto de adjuntos y caracteres por llamada. Los
  caracteres se miden sobre lo que de verdad se envía, en cada paso. Lo que no cupo se recorta de lo más viejo a lo más nuevo y
  se dice. Valores en [web/README.md](../web/README.md#topes-de-uso).

Esto no reemplaza los permisos: el rol y la aprobación los decide el servidor sin preguntarle a un modelo. Costo y precisión medidos
en [web/README.md](../web/README.md#revisión-del-uso).

## Chats que siguen trabajando

Cada turno corre en el servidor (`web/server/chat/jobs.ts`) y no depende de la pestaña que lo pidió.

```mermaid
sequenceDiagram
  participant UI as Interfaz
  participant J as Turnos en curso (jobs.ts)
  participant E as Motor (engine.ts)

  UI->>J: POST /api/chat
  J->>E: turno (en el servidor)
  E-->>J: texto, herramientas, aprobaciones
  J-->>UI: eventos en vivo (SSE)
  Note over UI: cambia de chat, recarga o cierra
  E-->>J: el turno sigue y se guarda cada 5 s
  UI->>J: GET /api/conversations/:id/stream
  J-->>UI: conversación como va + lo que falta en vivo
```

- Hasta 3 turnos a la vez por persona (`LIMITS.workingChats`); el siguiente se rechaza con 409 sin crear un chat vacío.
- Un turno termina solo, con Detener (`POST /api/conversations/:id/stop`), al borrar su conversación o los datos de la
  persona, al desactivar su cuenta o al apagar el servidor. Lo escrito hasta ahí se guarda con un aviso.
- `GET /api/chat/working` da los chats que trabajan sin tocar la base; la barra lateral lo consulta mientras haya alguno
  fuera de la vista y marca los que terminaron.
- Los turnos viven en el proceso del servidor: si se cae, la conversación conserva lo último guardado y queda como detenida.

## Mensajes, automatizaciones y avisos

El módulo `web/server/work/` arma sobre el mismo almacén (`web/server/store/work.ts`) tres cosas: mensajes entre personas
y solicitudes al líder (`people.ts`, `requests.ts`), automatizaciones con su historial (`automations.ts`) y avisos
(`notices.ts`). `index.ts` crea el conjunto y registra sus rutas. Los contratos de entrada y salida están en
`web/shared/work.ts`, el mismo esquema que valida la interfaz, el asistente y el servidor; `web/shared/flowWords.ts` dice el
flujo en palabras igual en la interfaz, la tarjeta de permiso y el asistente.

- **Canal en vivo (`live.ts`).** `GET /api/live` es SSE, por persona. Manda `aviso` (un aviso nuevo, completo),
  `mensaje` (un mensaje nuevo con su chat), `leido` (la otra persona leyó) y `cambio` (qué lista volver a leer:
  `mensajes`, `automatizaciones`, `recordatorios` o `avisos`). Un latido cada 20 s; la conexión se renueva a los 30
  minutos y se revisa el acceso otra vez; cada persona tiene hasta 20 pestañas y la más antigua cede. Vive en el
  proceso: quien no está conectado lo encuentra después en Mensajes y en sus avisos guardados. Al cerrar sesión, cambiar
  la contraseña o desactivar la cuenta, las conexiones de la persona se cierran; las pestañas con sesión vigente vuelven
  a conectarse solas.
- **Avisos.** Se guardan cifrados (tope de 200 por persona). Un mensaje nuevo entre personas solo llega en vivo y deja el
  mensaje sin leer; una solicitud sí se guarda como aviso. Lo que cada aviso abre está en su enlace (`mensajes`,
  `automatizacion`, `chat` o `recordatorios`).
- **Mensajes.** Solo en modo `multi`. Cualquier persona activa puede escribirle a otra; la conversación se pide de 50 en
  50. Una solicitud al líder es un mensaje con su `requestId`: al resolverla, el estado cambia en las dos bandejas y la
  persona recibe el aviso. Quien lo escribe en nombre de otra persona (el asistente, al atender una solicitud) deja
  `auto` en el mensaje.
- **Automatizaciones (`automations.ts`).** Un reloj cada 15 s (`TICK_MS`) revisa a las personas activas, de cuatro en
  cuatro. Cada vez que toca, `store.claimAutomation` cambia `next_run_at` con una condición (solo si todavía tiene el
  valor que se leyó): aunque dos procesos corran el reloj, una vez se corre una sola vez. Si la vez llega con más de una
  hora de atraso (Linky estuvo apagado), la ejecución queda `omitida`, avisa y no corre sola; un recordatorio sí llega,
  con la nota de que llegó tarde. Las veces perdidas no se acumulan: `claimAutomation` salta a la próxima fecha. Cada
  5 min, en horario laboral de Colombia, `remindUser` recuerda lo que sigue en `espera` (cada 4 h, hasta tres veces; la
  cuenta va en la ejecución). Su aviso lleva la ejecución (`ejecucion`): la interfaz la permite desde el mismo aviso con
  `POST /api/automations/runs/:id`.
- **Flujo en grafo.** Una automatización es `cuando` (disparador) con `si` (con cuáles HU o Tasks), `pasos` (hasta 12,
  `STEP_KINDS`) y `grafo` (el lienzo): nodos `si` (hasta 4) y nodos `paso` (cada uno apunta a su número en `pasos`), unidos
  por `aristas` desde `inicio` (el disparador); las que salen de un Si llevan `salida` (`si` o `no`). Un nodo puede
  tener varias aristas que le llegan (ramas que se juntan); `graphIssues` rechaza vueltas y conexiones repetidas, y
  `withGraph` deja `pasos` en el orden del recorrido (`walk`: primero todo lo de una rama y un nodo después de todas sus
  entradas, con `paths`, los caminos por los que le llega) y ordena lo que llega sin lugar (`layoutGraph`). Lo guardado sin grafo queda en fila
  (`linearGraph`). Los cambios del editor son de `shared/flowGraph.ts`.
  `itemsFor` arma las HU o Tasks del flujo: las que lo dispararon filtradas por `si`, las elegidas, o las que cumplen `si`
  ese día (`azure find` y un filtro en memoria; «anterior» y «siguiente» salen de las fechas de los sprints). `segmentsOf`
  junta los pasos de Azure seguidos en una sola `azure manage preview` (`azureActions` los traduce a acciones de `manage`:
  `cambiar`, `crear_task`, `crear_hu`, `clonar`), solo si son de la misma rama; los demás pasos van de a uno. Cada paso corre
  con las HU o Tasks de su rama (`branchPlan`: las que pasan cada Si por la salida de su camino; con varios caminos, la unión
  sin repetir); una rama sin ninguna no corre (`omitida`). Un Si con `remitente` o `asunto` (disparador de correo) o con
  `autor` o `mensaje` (de Google Chat) mira el correo o el mensaje (`eventMatches`, «contiene» sin tildes): manda todo por
  una salida y lo que sigue corre aunque no traiga HU ni Tasks; uno de HU o Tasks no deja pasar el correo ni el mensaje. `runSteps` los corre en orden: uno que falla
  detiene el flujo; uno que espera permiso deja la ejecución en `espera` con `resume` (desde qué paso y con qué HU o Tasks), y
  `settle`, al permitirlo, sigue desde ahí. Los textos llevan `{numero}`, `{titulo}`, `{estado}`, `{persona}` y `{hu}`
  (`fillItem`) y los datos del flujo (`Flow` en `work/google.ts`, `fillFlow`): `{enlace}`, `{nombre}` y `{archivo}` del archivo
  del disparador o del último paso que dejó uno (y por cada HU o Task, el suyo), `{remitente}` y `{asunto}` del correo que llegó y
  `{fila:Columna}` de «Leer una fila»; tras aplicar una propuesta de Azure, `{nueva:numero|titulo|sprint|estado|etiquetas|enlace}`
  de lo primero que creó (`keepCreated`, también al permitirla desde `settle`). «Leer una fila» con `buscar.vacia` toma la
  primera fila con esa columna vacía que la automatización no tomó (`filasTomadas`, por hoja, pestaña, número y contenido sin
  las columnas que ella misma escribe): así una hoja de pedidos se atiende una fila por ejecución, y escribir en la hoja que la
  dispara se permite solo en ese caso. «Actualizar una hoja» con `filas: "leida"` escribe en esa misma fila, con `verificar`
  sobre lo leído: si la fila cambió, no escribe. `crear_hu` pasa CECO, servicio, persona, código y consecutivo a `manage
  preview` (formato del área, `azure/huArea.ts`). `resume` guarda también el flujo. Lo que hizo cada nodo queda en la ejecución
  (`nodos`, por su id: estado y líneas; `esperan`, los del paso que espera permiso) para verla sobre el lienzo.
- **«Probar» (`simulate`, `POST /api/automations/preview`).** Corre los mismos tramos en modo prueba: la vista
  previa de Azure se arma y se borra, la hoja y el plan solo se leen, los mensajes y avisos se dicen en palabras y el pedido a
  la IA no se lanza. Con un disparador de Azure prueba con las que hoy cumplen. Devuelve también `nodos` (lo que haría cada
  nodo, con lo que cada Si manda por Sí y por No) para marcarlo sobre el lienzo. No guarda nada.
- **Páginas de automatizaciones (`client/src/features/automations/`).** No son un panel: `AutomationsPage` ocupa el lugar
  del chat según la dirección (`state/route.ts`: `/automatizaciones`, `/automatizaciones/nueva`, `/automatizaciones/<id>`,
  `…/<id>/corridas?corrida=<id>`, `/automatizaciones/plantillas/<id>` y `/automatizaciones/roles`); atrás y adelante del
  navegador cambian de página y el chat solo sigue las direcciones suyas. `AutomationEditor` arma la barra, la paleta, la
  columna de ajustes del nodo, la pestaña Corridas y la lista (teléfono); `FlowCanvas` es el lienzo (`@xyflow/react`, MIT)
  y se carga aparte, solo al abrir el editor. Encuadra solo (`frame`, al abrir, al cambiar el flujo y al abrirse o cerrarse
  los ajustes): todo si cabe entre 75 % y 100 %; si no, desde el disparador y corrido lo justo para ver el nodo elegido.
  `access.ts` dice qué nodo permite cada rol (y el motivo del candado) y `catalog.ts`, los grupos de la paleta.
- **Disparadores de Azure.** Cada 3 min por persona (`WATCH_MS`; `nudge` lo adelanta tras una escritura en Azure hecha
  desde Linky), `watchOne` lee con `azure find` lo que mira (sus elegidas, o las del sprint en curso de quien diga) y lo
  compara con `estados`, la fase de cada una la vez anterior, guardada cifrada en la automatización: «cambia de estado» corre
  con las que pasaron al estado elegido, «me asignan o crean una» con las que no estaban. «Se incumple una regla» lee
  `report rules` cada 30 min (`RULES_MS`) y compara con `fallas`, las Tasks que incumplían cada regla la vez anterior.
  Primero guarda lo de ahora y después corre: lo mismo no corre dos veces, y si la persona editó la automatización mientras
  tanto, gana su cambio. «Empieza o termina un sprint» guarda las fechas de los sprints (`azure board`, releídas cada 12 h) y
  con ellas `nextRun` pone la próxima vez, como una de hora.
- **Google Chat (`googleChat.ts`, `areaChat.ts`).** Publicar sale por el enlace del espacio de la persona (con clave de hilo)
  o por la cuenta del área (`areaChat.ts`): por la Google Chat API con OAuth de usuario (`chatApi.ts`: PKCE, estado de un solo
  uso, el token de actualización cifrado con la clave maestra en `platform_settings` y el de acceso en memoria; `ChatAccessLost`
  si Google deja de aceptarlo) o, solo en el equipo de una persona sin cliente OAuth, con el navegador en `cuenta-area/`. De a
  una operación; lo leído vale un minuto. La vista previa va en la ejecución (`chat`) y `chatEnviados` guarda la huella de lo publicado cada día (lo
  incierto también: no se reenvía). «Cuando pasa algo en Google Chat» (`watchChat`) lee el espacio con la misma pasada de
  los disparadores de Azure y compara con `chatVistos`: la primera vez solo toma nota; después corre una vez por mensaje
  nuevo que cumpla (`chatMatches`: nunca lo firmado por Linky; una persona, sus hilos y menciones; un líder, también la
  revisión y su equipo), con el mensaje (`{autor}`, `{mensaje}`, su hilo) y las HU o Tasks que cita. Una solicitud por
  Google Chat queda como solicitud de la persona en Linky y `chatSolicitudes` guarda su hilo para que la regla del líder
  responda también ahí (`echo` en `leaderRule.ts`).
- **Disparadores de Google.** «Cambia una hoja o un archivo» guarda los ids de Drive que mira (`archivoIds`, `carpetaId`);
  `syncWatch` le dice al puente qué vigilar (`puente.watchFiles`) y el puente lo lee en sus vueltas (`drive_versiones`, cada 5 min o
  30 fuera de horario), en memoria. `watchFilesOf` compara la versión de cada uno con `versiones` (la primera lectura es el punto de
  partida) y corre una vez por archivo que cambió. «Llega un correo» lee los correos recibidos de ayer y hoy que ya trajo el puente
  (con sus etiquetas, puente 5), filtra por remitente, asunto y etiqueta, y recuerda los vistos (`correosVistos`, `correoDesde`): al
  guardarla, los que ya estaban cuentan como vistos. Los números de HU o Task del asunto son las del flujo. Guardar y pausar
  reinician el punto de partida.
- **Drive y correo (`work/google.ts`, `puente/drive.ts`).** `plan` resuelve cada paso con lo que la persona ve ahora (nombres,
  carpetas, a quién; las reglas de rol en `recipients`) y arma los documentos de Linky (informe de horas con `hoursOf`, evidencia con
  `azure item`) en su carpeta de trabajo, con su sha256. La ejecución que espera permiso guarda el plan (`google`) y su huella;
  `apply` lo hace con el puente y deja en el flujo lo creado. Cada orden lleva una clave (automatización, paso, HU o Task y día): el
  script la busca antes de crear, subir o enviar, así que repetirla no duplica. Sin respuesta de Google, queda «No se supo si
  quedó». Compartir o escribir fuera del equipo pregunta siempre (`siempre`), salvo «Aplicar sin preguntarme».
- **Modelo anterior.** Lo guardado como «cuándo» + una sola acción (`hacer`) se lee en pasos (`upgradeDraft` y
  `upgradeStored`, también al recibirlo por la API o el asistente), y lo que está en pasos sin grafo, con sus pasos en fila. La
  migración 0022 agrega la columna `modelo` (1 el anterior, 2 en pasos, 3 con grafo; la 0024 marca el paso a 3) y, al
  arrancar, `recover()` llama a `store.upgradeWork`, que vuelve a cifrar con su grafo lo de cada persona (las copias
  compartidas, con la clave de quien comparte).
- **Hojas (`stepSheet`).** Sin IA: por cada HU o Task (hasta 30 por vez) lee la pestaña por el puente con `buscar`, toma
  las filas cuya columna contiene su número o título y arma las celdas con `{numero}`, `{titulo}` y `{estado}`. La vista
  previa y la escritura son las del puente (`sheets.prepare` y `sheets.apply`, con la huella y la revisión de que la fila
  no cambió); la que espera permiso guarda su id y su huella.
- **Plan del área (`stepPlan`, `stepTabs`).** Sin IA. `sheets.planOf` lee completa la pestaña de la persona con el formato del
  líder; `puente/plan.ts` la compara con sus Tasks del sprint y sus HU y devuelve celdas y filas nuevas (de abajo hacia arriba,
  con su fila modelo, sus fórmulas y las sumas que deben crecer). Va por `sheets.prepare`/`apply` como cualquier cambio de hoja;
  en un Excel, `excel.ts` compara el libro con el esperado (`expectedBook`). Sin estado elegido, «cuando cambie de estado» corre con
  cualquier cambio de las Tasks propias y con las nuevas. `stepTabs` crea desde la modelo las pestañas de quien no tiene
  (`sheets.planTab`, solo el líder); la regla de solicitudes lo hace para quien pide si sus «Reglas para la IA» lo permiten.
- **Pedido que deja un permiso.** Si el turno programado deja tarjetas pendientes, la ejecución queda en `espera` con sus
  ids (`approvals`) y lo que muestran. Permitirla corre `decideChat`, el mismo turno de aprobación del chat (en `routes.ts`);
  si Linky prepara otra vista previa al seguir, la ejecución vuelve a esperar con la nueva. Un pedido al asistente no
  retrasa a las demás personas. Estados de una ejecución: `corriendo`, `hecha`, `espera` (pide permiso), `nada` (no había
  qué cambiar), `fallida`, `omitida` y `descartada`.
- **Reinicio.** Al arrancar, `recover()` pasa a `fallida` las ejecuciones que quedaron en `corriendo`, con el detalle de
  revisar cómo quedaron. Las que esperan permiso siguen esperando. El reloj arranca al final del arranque y se detiene con el
  servidor.
- **Cambios en Azure (`azureWork.ts`).** Usa el CLI de la persona, con su credencial y su alcance: `azure find --ids`
  para las HU y Tasks elegidas y `azure manage preview` para la propuesta. La propuesta se guarda en la carpeta de
  trabajo de la persona y se aplica con `azure manage apply --approve --snapshot`, igual que el panel. Si una HU o Task
  elegida cambió desde que se programó (otra fase u otra persona), se pregunta; al aplicar, la revisión del item
  (`If-Match`) frena lo que cambió después de la propuesta. Editar la automatización descarta lo que esperaba.
- **Lo que le piden al líder (`leaderRule.ts`, `requestAgent.ts`).** Un mensaje o una solicitud a un líder con esta automatización lo
  atiende un asistente con herramientas de lectura (`buscar`, `ver`, `sprints`) y una de propuesta (`proponer`), que arma la vista
  previa en Azure y le devuelve los bloqueos para que los corrija. Termina al proponer, preguntar, responder o dejárselo al líder. El
  servidor pone la cuenta de quien pide, el sprint, las etiquetas y el CECO, y nada se escribe sin el permiso del líder (salvo Tasks
  nuevas, si él lo eligió). Los mensajes de una misma persona se atienden en orden.
- **Conexión con el motor de chat (`chat/jobs.ts`, `chat/engine.ts`).** Un pedido al asistente corre como un turno
  más de la persona: `runChat` espera un lugar entre sus chats de trabajo (hasta 15 min, `jobs.room`) y lo lanza con
  `jobs.start`. El turno lleva `work.scheduled = true`: no crea, cambia ni corre automatizaciones (solo puede leer las
  suyas), pero sí escribir mensajes en modo `multi`. Lo que deja pendiente un turno de este tipo queda como permiso de su
  chat.
- **Herramientas del asistente (`linky/workTools.ts`).** Se suman a las del chat (ver tabla). Leer no pide permiso.
  Las escrituras se arman en el servidor con los datos ya validados, no con lo que diga el modelo, y pasan por la
  tarjeta **Permitir / No permitir** según [ROLES-Y-PERMISOS.md](ROLES-Y-PERMISOS.md#automatizaciones).

| Herramienta | Qué hace | Permiso |
|---|---|---|
| `mensajes` | Con quién puede hablar la persona, lo último de cada chat y lo que falta por leer; o la conversación con una persona | No |
| `mensaje_enviar` | Escribe a otra persona de Linky a nombre de quien conversa | Tarjeta; en modo Acceso total, no |
| `automatizaciones` | Las automatizaciones de la persona, su próxima vez y su historial | No |
| `automatizacion_guardar` | Crea o cambia una automatización completa, con su flujo de pasos (`id` para cambiarla) | Tarjeta si autoriza escribir sin preguntar o si escribe a otras personas, y su modo es Normal |
| `automatizacion_probar` | Lo que haría ahora una automatización, sin escribir nada (como «Probar» en el editor) | No |
| `automatizacion_borrar` | Borra una automatización (pausarla es guardarla con `activa` en `false`) | Tarjeta en cualquier modo |
| `automatizacion_ejecutar` | Corre una automatización ya, sin esperar su hora | No; un cambio en Azure pide permiso como a su hora |
| `automatizacion_permitir` | Aplica o descarta una ejecución que espera permiso (`automatizaciones` las lista en `esperanPermiso`) | Aplicar: tarjeta en cualquier modo; descartar, no |
| `plantillas` | Las plantillas que la persona puede usar, con lo que hace cada una y lo que le falta | No |
| `plantilla_usar` | Crea con una plantilla la automatización de la persona (con `dia` y `hora` si le faltan) | Como `automatizacion_guardar` |
| `plantilla_guardar` | Guarda una automatización propia como plantilla; `compartir`, con su equipo | Tarjeta solo si la comparte y su modo es Normal |
| `drive_archivo` | Un archivo o carpeta de Drive por su enlace, o por nombre o ruta, también en subcarpetas (`linky/googleTools.ts`) | No |
| `drive_traer` | Trae un archivo de Drive a la conversación (lo de Google, como Office), con los topes y validaciones de los adjuntos | No |
| `drive_hacer` | Crear desde una plantilla, copiar, mover, renombrar, compartir, subir (informe, evidencia o un archivo del chat), reemplazar el contenido de un archivo (mismo id; no si cambió desde que se leyó) o crear una carpeta | Tarjeta con los nombres reales; en Acceso total no, salvo fuera del equipo |
| `correo_enviar` | Envía un correo desde su Gmail, con un informe o una evidencia adjunta | Igual que `drive_hacer` |

Las herramientas de Mensajes solo existen en `multi`. Un turno que lanzó una automatización no recibe
`automatizacion_guardar`, `automatizacion_probar`, `automatizacion_borrar`, `automatizacion_ejecutar`, `automatizacion_permitir`,
`plantilla_usar`, `plantilla_guardar`, `drive_hacer` ni `correo_enviar`.

- **Plantillas (`templates.ts`).** Las de fábrica son datos del servidor (`FACTORY`, con id `fabrica:…`), filtradas por rol,
  modo `multi` y si hay IA; no se cambian ni se borran. Las propias van en `automation_templates`, cifradas con la clave de
  su dueña. Compartir una crea una copia por persona del equipo en `automation_template_shares`, cifrada con la clave de quien
  comparte; se rehacen al cambiarla y, al listar, cada pocos minutos (para quien entró al equipo después). Una copia solo
  vale si quien la compartió sigue siendo su líder. En la interfaz, «Usar» abre el editor en lienzo con el borrador de la plantilla y
  al guardar lo manda a `/use` como `draft`; el asistente la usa tal cual (con `dia` y `hora` si le faltan). Las dos pasan
  por `automations.save` con el id de la plantilla (`plantilla` en la automatización: así se sabe que «ya la usas»).

## Velocidad con muchas personas

- **Arranque.** Cada herramienta corre en un [proceso caliente](#procesos-calientes) de la persona. El CLI se compila una sola
  vez (`agent/lib/mcp/cliEntry.ts`, en `node_modules/.cache/linky`) y se vuelve a compilar solo si cambia `agent/`. La imagen
  de Docker lo trae compilado.
- **Cupo.** `web/server/linky/slots.ts` limita los procesos a la vez en todo el servidor y reparte los turnos por persona.
  La espera por un puesto, y la de Google, cuentan dentro del tiempo de cada llamada (`cli` en `linky/workspace.ts`): ninguna
  espera más que su límite. Guardar el perfil y anotar una reunión no hacen fila.
- **Navegador.** Solo hace fila quien lo usa de principio a fin (Google Chat, Gmail, descargas). En las demás consultas el
  núcleo da el turno del navegador a la parte que lo necesita.
- **Conexiones al abrir la interfaz.** `doctor --no-browser`: comprobaciones a la vez, sin navegador (la sesión de Google es
  la última vista, `browser/googleState.ts`) y sin frenar el chat. **Revisar** sí la comprueba. Nada detiene el proceso: los
  procesos del sistema (PowerShell en Windows, de 1 a 12 s) solo se listan si un perfil de Linky tiene la marca de un Chrome
  que lo usa, y entonces a la par de Azure; playwright-core solo se ubica (no se carga) y `git fetch` para saber si hay arreglos
  nuevos corre a lo sumo cada 10 minutos por copia de Linky.
- **Azure.** Consultas independientes a la vez, con un tope por organización (`AZURE_PARALLEL`). Las horas de un mes leen el
  historial de cada item una sola vez (`readCompletedHours`). Lo que solo depende del proyecto (estados, HU del proyecto) se
  pide apenas se sabe el proyecto, a la par de lo demás.
- **Informe de horas.** Ripor se abre al empezar y sus días se leen apenas Azure dice las fechas del sprint, mientras Azure lee el
  historial de las Tasks.
- **Calendar con el navegador.** El día leído se guarda 5 minutos en la carpeta de la persona (`calendar/dayCache.ts`, sin
  clasificar: las reuniones que confirmó o ignoró se aplican en cada lectura), así `day`, `azure hours` y `alerts` del mismo
  rato no vuelven a abrir Chrome.
- **Modelo.** Las instrucciones empiezan por lo que es igual para todos y terminan con lo de cada persona: el proveedor
  reutiliza ese comienzo. No traen preguntas de ejemplo: la intención y el idioma los entiende el modelo. Los recuerdos,
  permisos pendientes y el vector del mensaje se leen a la vez, y el JSON de las herramientas viaja sin sangrías. Cuando la
  conversación crece, los resultados de herramientas anteriores a los tres últimos mensajes van recortados y las reglas que
  acompañaron esos pedidos ya no viajan (vuelven con el mensaje que las necesite); el historial guardado queda completo.

`web/tests/load.test.ts` simula a muchas personas a la vez (`LINKY_LOAD_PEOPLE`). `web/tests/medida.test.ts` mide el tiempo por
herramienta y lo que recibe el modelo en cada mensaje: `LINKY_MEDIDA=<carpeta> npx vitest run medida` en `web/`.

### Procesos calientes

`agent/lib/mcp/warm.ts` mantiene procesos de Node con el CLI cargado (`warmHost.ts`); una llamada los usa en milisegundos.

| Garantía | Cómo |
|---|---|
| Nunca se mezclan dos personas | Un proceso queda ligado a la persona de su primera llamada y atiende una a la vez. Lo revisan quien lo asigna y el propio proceso |
| Una llamada no ve nada de la anterior | El CLI se evalúa de nuevo en cada llamada (todo el estado de sus módulos es nuevo); el entorno, los argumentos y el código de salida se ponen desde cero y se borran al terminar. El rol (`LINKY_ACCESS`) se lee en cada llamada |
| Uno que falla no afecta a nadie | Si se cae, se cuelga o se cancela, se mata con su árbol y la siguiente llamada usa otro. Si no alcanzó a empezar, se repite en otro; si ya había empezado, nunca se repite |
| Uno que dejó algo abierto no se reutiliza | Con un navegador, un proceso hijo o un temporizador pendiente, termina solo y la respuesta espera ese final |
| No quedan procesos huérfanos | Al apagarse el servidor se cierran todos. Si el servidor se cae, cada uno lo nota y se cierra (termina antes la escritura que tuviera a medias) |

Siempre hay uno o varios de repuesto sin dueño. Uno sin uso se cierra a los dos minutos y uno con cien llamadas se cambia. Cuántos
caben sale de la memoria (`slots.ts`); al llegar al tope sale el que lleva más tiempo sin uso. Los inicios de sesión que esperan a la
persona, y una instalación sin el CLI compilado, usan un proceso nuevo. Lo prueba `tests/warm.test.ts`.

### Herramientas y reglas según lo que se pide

| Va siempre | Se busca por vectores con el mensaje de la persona |
|---|---|
| Cómo funciona la interfaz, la memoria y las reglas que nunca se rompen (`AGENTS.md`) | Secciones de las skills y de `AGENTS.md`, y las notas de la interfaz (`ai/knowledge.ts`) |
| Herramientas de registrar y revisar el día, y de la memoria | Las demás de su rol, cada vista previa con su escritura |
| Los nombres de las demás de su rol y `herramientas_buscar` | Lo que el modelo pida por nombre o por lo que necesita |

Los vectores propios (`ai/vectors.ts`: palabras y trozos de palabra con peso por rareza) no necesitan proveedor y tardan menos de
un milisegundo. Con un proveedor de vectores conectado se combinan con los suyos. Un mensaje muy corto se busca junto con lo
último que dijo el asistente.

Lo que se trajo sigue a la vista y lo nuevo se agrega al final; las reglas viajan en el mensaje que las necesitó. Así el comienzo
no cambia y el proveedor lo reutiliza. Esto no da permisos: el rol y la aprobación se revisan al ejecutar.

Con los modelos de Claude que atan su razonamiento a la conversación (Sonnet, Opus y Haiku 5.5, Opus 5, Opus 4.8, Fable y
Mythos; `ai/claudeChat.ts`), cambiar las herramientas o las instrucciones de arriba a mitad de una conversación hace que Anthropic
rechace la llamada y vuelva a escribir toda la caché. Con ellos:

| Qué | Cómo |
|---|---|
| Herramientas | Siempre todas las del rol, en el mismo orden y texto: las de base a la vista; las demás con `defer_loading` |
| Las que se ponen a la vista | Las que trae `herramientas_buscar`, como `tool_reference` (solas en su resultado; su texto y reglas, en un mensaje de sistema detrás); las de cada pedido, en un mensaje de sistema después del mensaje de la persona |
| Instrucciones | Arriba solo las fijas; lo de la persona (fecha, modo, recuerdos, pendientes, tema) en ese mismo mensaje de sistema, solo si cambió |
| Historial | Solo crece: nada enviado se reescribe y el razonamiento vuelve tal cual |
| Si aun así lo rechaza | La llamada se repite una vez descartando el razonamiento que no calza (`drop_block`); la conversación sigue así y queda `ai.razonamiento_descartado` en la auditoría. Pasa, por ejemplo, después de recortar o resumir lo antiguo |

Los demás proveedores reciben solo las herramientas a la vista, como antes; si el plan B de un chat de Claude es otro proveedor,
recibe lo mismo (`forOtherProvider`).

## Módulos

### Núcleo (`agent/lib/`)

| Módulo | Responsabilidad |
|---|---|
| `cli/` | `main.ts` (entrada y comandos del día y de Ripor), un archivo por grupo (`azureCmd`, `taskCmd`, `hoursCmd`, `riporHttp`, `reportCmd`, `calendarCmd`, `mailCmd`, `chatCmd`, `devCmd`, `googleCmd`, `secretsCmd`), `day`, `doctor` y `alerts`; `commands.ts` (superficie y `CLI_ONLY`), `args.ts` (`--opcion valor` o `--opcion=valor`), `output.ts` (contrato de salida JSON) |
| `mcp/` | `server.ts`: JSON-RPC por stdio, herramientas con tiempo máximo, cola para el navegador; `cliEntry.ts`: compila el CLI una vez; `warm.ts` y `warmHost.ts`: procesos calientes, cada uno de una persona; `tools.ts`: esquemas y traducción a argumentos del CLI |
| `planning/` | JSON del día y cobertura de la jornada, horario y zona (`LINKY_TZ`), fechas, regla "sin fechas en descripciones", márgenes de estimación |
| `apply/` | Preview y apply del día con `snapshotHash`, revalidación y política de cierre (`policy.ts`), registro de operaciones (`idempotency.ts`) |
| `azure/` | Cliente REST con tiempo máximo y reintentos solo en lecturas (`http.ts`, `client.ts`), organizaciones y credenciales por organización (`orgs.ts`, `access.ts`), actividad, sprints y sus Tasks (`sprint.ts`), horas por día de un sprint (`sprintHours.ts`), reglas del área sobre el sprint (`sprintRules.ts`) y al escribir una Task (`taskRules.ts`), CECO de las HU (`ceco.ts`, `cecoHus.ts`), entrega planeada en lote (`targetBatch.ts`), búsqueda (`--ids` para una lista de ids), tablero (con `yo`, la cuenta dueña del token), detalle, PR y commits de todo lo que el token puede leer, con el proyecto por defecto deducido de los items de la persona (`explore.ts`), gestión de HU, Tasks y sprints en una aprobación (`manage.ts` propone, `manageApply.ts` escribe), HU, campos, estilo, Tasks (`tasks.ts`), horas, estados, papelera con huella (`recycle.ts`), adjuntos, vencimiento del PAT desde Gmail (`patMail.ts`), sesión web (`webSession.ts`), alcance de escritura según el rol (`scope.ts`), «Puedo crear HU» por proyecto comprobado con `validateOnly` (`huPermission.ts`), doble HTTP para pruebas (`fakeHttp.ts`) |
| `report/` | `hours.ts`: informe de horas por día (Azure, Ripor y jornada); `rules.ts`: estado de cada regla del área. Puros y sin red |
| `ripor/` | Reglas (`policy.ts`), preview y apply, journal, mes y festivos de Colombia, sugerencia, configuración; `http/`: las peticiones del formulario de `ripor.co/u/horas`, sesión y renovación con Google; `uiCheck.ts`: verificación del modo navegador guiado |
| `calendar/` | Exportación ICS en ZIP leída en memoria (`export.ts`, `zip.ts`, `ics.ts`), vista del día como respaldo (`agenda.ts`), dirección secreta iCal sin navegador (`ical.ts`), reuniones confirmadas (`meetings.ts`), las de varias cuentas en un solo día (`merge.ts`, con el identificador común de `uid.ts`), descarga de adjuntos de Drive (`download.ts`) |
| `google/` | Cuenta conectada con «Continuar con Google»: permiso y renovación (`oauth.ts`), Calendar y Gmail por API (`api.ts`); lo que trae el puente, desde un archivo cifrado de esa llamada (`bridge.ts`); cuentas adicionales de solo lectura: registro (`accounts.ts`) y conectar, revisar y desconectar (`extras.ts`) |
| `mail/` | Correos del día en Gmail, solo lectura (`gmail.ts`), y los de todas las cuentas (`accounts.ts`) |
| `chat/` | Lectura y envío en Google Chat, registro de envíos (`sentLog.ts`), configuración del chat y mensajes de inicio y cierre desde Azure |
| `dev/` | Commits del día con `git` (remotos sin credenciales), PRs de Azure Repos y GitHub (`github.ts`: cuentas, «Conectar con GitHub», trabajo del día por login y correos, relación con las Tasks y caché; `githubFake.ts`: el GitHub simulado de las pruebas y de `LINKY_GITHUB_MODE=mock`) |
| `browser/` | Perfil compartido y su ciclo de vida (`shared.ts`), ventana de inicio de sesión (`launch.ts`), lectura de Google con fallas clasificadas (`googleRead.ts`), limpieza de huérfanos (`cleanup.ts`); `setup.ts` y `mcpAdapter.ts` para el modo navegador guiado |
| `security/` | Servicio de secretos (`secretStore.ts`), bóveda cifrada (`vaultStore.ts`), auditoría de accesos (`secretAudit.ts`), secretos troceados para el límite de Windows (`chunkedSecret.ts`), PAT y su ciclo de vida, entrada oculta, URL de organización, directorio de datos fuera del repo (`paths.ts`), errores sin credenciales (`redact.ts`), huellas SHA-256 (`hash.ts`) |
| `storage/` | `jsonFile.ts`: JSON locales con escritura atómica, carpeta `0700` y archivo `0600`; un archivo dañado es un error, nunca un registro vacío. `fileLock.ts`: candado entre procesos para leer, cambiar y guardar |
| `profile/` | Perfil de la persona (`profile.json`): lo que se deduce de su Azure (`deduce.ts`), cuándo se arma y se completa, lo puesto a mano que no se cambia y la identidad verificada con el token (`auto.ts`) |
| `alerts/`, `reminders/`, `messaging/`, `evidence/`, `contrib/` | Avisos, regla única de día pendiente del registro diario (`reminders/pending.ts`, `collect.ts`), borradores de mensajes del día, validación de enlaces e imágenes de evidencia, reglas de `npm run contribute` |

`agent/agent.ts`, `agent/tools/` y `agent/channels/` son un adaptador opcional para el framework eve; el CLI, el MCP y
la web no lo usan. Sus herramientas toman la credencial de Azure como el CLI (`azure/access.ts`): el PAT de
`azure connect` de la organización principal, u otra con `org`.

### Web (`web/`)

| Módulo | Responsabilidad |
|---|---|
| `server/index.ts`, `http.ts`, `routes.ts`, `errors.ts` | Arranque, cabeceras, límites de peticiones, rutas y errores (solo los esperados salen con su mensaje) |
| `server/config.ts` | Configuración por variables de entorno, validada al arrancar |
| `server/security/` | Sesiones, CSRF y roles (`auth.ts`), cuentas y bloqueo (`accounts.ts`, `password.ts`), gestión de personas (`admin.ts`), claves y cifrado (`crypto.ts`), auditoría de accesos a secretos (`secretAccess.ts`) |
| `server/store/` | Interfaz `Store` con SQLite y PostgreSQL, cifrado de columnas (`sealed.ts`), migraciones (`migrate.ts`), mensajes, automatizaciones y avisos (`work.ts`), la clave maestra contra la base: testigo, muestra, registro de lo cifrado y limpieza (`keyCheck.ts`), filas que no abren con la clave actual, que las lecturas omiten (`unreadable.ts`) |
| `server/work/` | Mensajes entre personas y solicitudes al líder (`people.ts`), automatizaciones en grafo y su reloj (`automations.ts`, `when.ts`, `azureWork.ts`), regla del líder para las solicitudes (`leaderRule.ts`, `requestRule.ts`), avisos (`notices.ts`) y canal en vivo `/api/live` (`live.ts`); `index.ts` lo arma y registra sus rutas |
| `server/reminders/` | Recordatorios del registro diario: planificador con reloj inyectable que se detiene con el servidor (`reminders.ts`) y rutas (`routes.ts`); revisa a cada persona con el comando `reminders` del núcleo |
| `server/chat/`, `server/ai/`, `server/memory/` | Turnos del chat y resumen del historial (`engine.ts`), turnos en curso (`jobs.ts`), acciones directas sin proveedor de IA (`local.ts`), proveedores de IA, instrucciones del modelo (`system.ts`, `knowledge.ts`) y qué herramientas y reglas lleva cada mensaje (`select.ts`, `vectors.ts`), memoria por persona (`memory.ts`) y lo hablado en sus otros chats (`otherChats.ts`) |
| `server/uso/` | [Uso responsable](#uso-responsable): servicio (`index.ts`), revisiones cortas con el modelo (`revision.ts`), texto de lo que sale (`salientes.ts`, `legible.ts`), marcas y recortes de lo que entra (`datos.ts`), topes (`topes.ts`), lo que usa cada turno (`turno.ts`) y rutas (`routes.ts`) |
| `server/linky/` | Espacio de Linky de cada persona (`workspace.ts`), conectores (`connectors.ts`) y perfil por tarjeta (`profile.ts`), herramientas y permisos (`tools.ts`, `permissions.ts`), rol hacia el CLI (`access.ts`), «Puedo crear HU» de cada persona: activar, quitar, pendientes y lo que Azure niega (`huPermission.ts`), registro en Ripor con su tarjeta (`ripor.ts`), conectores (`connectors.ts`), escrituras inciertas (`uncertain.ts`), solicitudes al líder (`requests.ts`), herramientas de mensajes y automatizaciones (`workTools.ts`), errores del CLI en palabras para la persona (`cliError.ts`), comandos del CLI de las salidas y las reglas convertidos en la herramienta equivalente antes de llegar al modelo (`sinComandos.ts`: en la web la persona nunca ve un comando) |
| `server/files/` | Adjuntos cifrados, tipo real por contenido y rechazo de comprimidos y de documentos que crecen demasiado al abrirse, por tamaño, cantidad o proporción (`sniff.ts`), el adjunto tal como lo recibe el modelo (`describe.ts`), la revisión de los videos y la duración de los audios (`video.ts`), qué traen de verdad las pistas de un audio o video (`tracks.ts`), borrado dentro de la carpeta de la persona (`safeRemove.ts`). Lo pesado corre en un hilo aparte con tiempo y memoria acotados (`isolate.ts`, `extract/`): imágenes a JPEG o PNG (HEIC con libheif, AVIF y JPEG por WebAssembly, TIFF, BMP, ICO y RAW), y texto de Word, Excel, PowerPoint, OpenDocument, RTF, Apple y correos; los documentos que arma Linky se guardan aquí como versiones. `view/` convierte un archivo en su vista fiel por partes ([Ver un archivo](#ver-un-archivo)) y `views.ts` las guarda en memoria mientras se usan. `query/` consulta todas las filas de una hoja: `table.ts` halla el encabezado, los tipos y los totales, y `run.ts` filtra, agrupa, calcula y cruza. `pages.ts` lee PDF y documentos largos por páginas: el texto con pdf.js (`extract/pdf.ts`) y las hojas escaneadas, como imagen, con un proveedor que tenga visión. Sin visión (o si ninguno pudo leerlas), `ocr.ts` saca el texto de fotos y hojas escaneadas en el servidor: Tesseract (tesseract.js, Apache-2.0) con el modelo de español instalado, sin red; no abre una imagen sin leer antes en su encabezado que cabe (`extract/imageSize.ts`); si la primera lectura sale mal, `extract/ocrImages.ts` la endereza y prepara para otro intento en el hilo aislado. Hay un solo lector: las pasadas se turnan entre las personas, con tiempo acotado por imagen y por mensaje. `tools.ts` describe las herramientas `hoja_consultar` y `archivo_leer` al asistente |
| `server/documents/` | Documentos del asistente. `tools.ts` describe las herramientas; `index.ts` las ejecuta y guarda cada resultado como versión (`file_docs`). Al crear: el pedido se valida con zod (`spec.ts`), se resuelve con formatos, fórmulas y colores (`resolve.ts`, `formula.ts`), se pasa a la forma del formato pedido (`adapt.ts`) y `build.ts` lo arma con el generador que toca: Word (`word.ts`), Excel (`excel.ts`), PowerPoint (`powerpoint.ts`), PDF (`pdf.ts`), OpenDocument (`odf/`: texto, hoja y presentación con la geometría de las láminas; `odf/formulas.ts` pasa las fórmulas entre las dos escrituras), CSV, TSV, Markdown y los demás de texto y datos (`plain.ts`), y el correo como borrador `.eml` (`mail.ts`). JPG y WebP salen del PNG en el hilo de imágenes. Al cambiar: `change.ts` aplica cada cambio sobre el pedido guardado, con las referencias de `pieces.ts` (`s2.b3`, `h1.g1`), la cuadrícula común de tablas, hojas y gráficas (`grid.ts`) y sus totales (`totals.ts`). Las gráficas nativas salen de `chartXml.ts` y las dibujadas de `shared/chartScene.ts`. Los diagramas los acomoda `shared/diagram/` (por capas en `layered.ts`, los demás en `others.ts`) y salen como formas de Office (`officeShapes.ts`), como escena en PDF y HTML, o como imagen (`figures.ts`, con `raster.ts` para el PNG); `graph.ts` los cambia sin cortar sus flechas. Las imágenes y firmas de la persona se preparan en el hilo aislado (`images/`). `web/` arma la presentación en HTML: una página que se acomoda a cada pantalla, con tres dibujos de cada figura y un guion fijo. `pages.ts` cuenta las páginas que Word mostrará. Word, Excel y PowerPoint llevan dentro la copia del pedido (`ooxml.ts`) para reconocerlos si se vuelven a subir Las láminas tienen una sola geometría (`shared/slides.ts`): PowerPoint, PDF y la vista dibujan la misma, y de ahí salen los avisos de lo que no cabe. |
| `server/documents/edit/` | Archivos que sube la persona. `index.ts` decide según el tipo y `fragments.ts` arma lo nuevo con los generadores de arriba, con los colores y la letra del archivo. El archivo ajeno solo se abre en el hilo aislado (`worker.ts`): `package.ts` lee y escribe solo las partes que cambian y las demás vuelven con los mismos bytes; `xmlEdit.ts` cambia el tramo tocado de un XML; `word.ts`, `excel.ts` (con `refs.ts`, que corre las referencias del libro), `powerpoint.ts` (marcadores y diseños de la plantilla), `charts.ts` y `pdf.ts` hacen cada cambio. `html.ts` cambia una página o presentación en HTML cosiendo cada cambio en su lugar (la lee `files/html/dom.ts`). `plain.ts` edita texto y CSV, y `content.ts` saca el contenido para rehacerlo en otro formato. `odf.ts` lee un OpenDocument a la forma de Linky y cambia textos y celdas en su sitio (parte las filas y celdas repetidas y vuelve a calcular las fórmulas que entiende); `old.ts` lee Office anterior a 2007 y RTF, que se rehacen: su formato no se escribe. La tabla de formatos del manual la escribe y la vigila `tests/formatos-matriz.test.ts`. |
| `server/google.ts` | «Continuar con Google» (OAuth con PKCE) |
| `server/puente/` | Google y Ripor sin navegador: conexión y vueltas del [puente](PUENTE-DE-GOOGLE.md) (`puente.ts`), hojas de cálculo (`sheets.ts`), el plan de trabajo del área (`plan.ts`) y Excel guardado en Drive, editado en su sitio (`excel.ts`), código listo para publicar (`script.ts`), botón de Ripor (`ripor.ts`) y su sesión viva (`keepRipor.ts`); el script está en `google/puente/` y lo del asistente en `linky/sheetTools.ts` |
| `server/azure.ts` | Panel de Azure: tablero, detalle, cambios con vista previa y solicitudes al líder (que llegan a Mensajes) |
| `server/reports.ts`, `server/linky/hoursReport.ts`, `hoursCsv.ts` | Informe de horas: el propio y el del área (solo admin), con el CLI de cada persona, resultado guardado 5 minutos y CSV |
| `server/cuentas.ts`, `server/mantenimiento.ts` | Herramientas del operador: cuentas (`npm run web:cuentas`) y filas que no abren con la clave maestra (`npm run web:mantenimiento -- ilegibles`, en seco salvo `--si`) |
| `shared/` | Esquemas, límites, roles y mensajes que usan el servidor y el cliente; trabajo entre personas en `work.ts` (mensajes, automatizaciones con su grafo, avisos y eventos de `/api/live`), el flujo en palabras en `flowWords.ts` y los cambios del lienzo en `flowGraph.ts`; documentos, sus colores, formatos y la geometría de las gráficas en `documents.ts` y lo que lo acompaña |
| `client/` | Interfaz React: chat con tarjetas de aprobación, conectores con lo que Linky dedujo de la persona, memoria, visor de cualquier archivo (`features/viewer/`), tarjeta de los documentos que arma Linky, personas, informe de horas; los avisos en una sola pila abajo a la derecha (`ui/toasts.tsx`: los cortos y los que llegan, tres a la vista, el mismo renueva al anterior); identidad y mascota de LinkTIC (`ui/brand.tsx`) |

Tablas en [MODELO-DE-DATOS.md](MODELO-DE-DATOS.md); cifrado y retención en [DATOS-SENSIBLES.md](DATOS-SENSIBLES.md).

## Ver un archivo

```mermaid
sequenceDiagram
  participant V as Visor
  participant S as Servidor (views.ts)
  participant H as Hilo aislado (view/)
  V->>S: GET /api/files/:id/view/0
  S->>S: ¿es suyo? Lo descifra en memoria
  S->>H: archivo (90 s, 768 MB)
  H-->>S: parte 0, comprimida
  S-->>V: parte 0: se ve la primera página
  H-->>S: partes 1, 2… e imágenes
  V->>S: pide las demás a medida que las necesita
```

- **Nunca viaja HTML.** El hilo manda nodos (etiqueta, estilo, atributos, hijos; `shared/fileView.ts`) y la interfaz crea cada uno con
  una lista corta de etiquetas y atributos permitidos (`nodes.ts`), en una raíz aparte. Sin scripts, macros, objetos ni direcciones de
  afuera; la política de contenido de la página lo impide además por su cuenta. El HTML de un
  correo se convierte a esos mismos nodos en el hilo aislado (`view/html.ts`); un SVG, suelto o dentro de un archivo, se
  escribe de nuevo solo con lo que dibuja (`view/svg.ts`); y el HTML que trae un Markdown, solo con su formato
  (`ui/codeBlocks.ts`). Todos leen el marcado con `shared/markup.ts`: ningún HTML ajeno llega al navegador para que lo
  interprete. La descarga entrega siempre el archivo original.
- **Una página HTML** es la excepción, y por eso va encerrada (`files/pageRoutes.ts`). El hilo la limpia (`files/html/page.ts` y `css.ts`: sin guiones, manejadores, marcos ni
  direcciones de fuera, y en los estilos solo funciones conocidas) y se sirve
  con su propia política: sin red, sin marcos, sin formularios y con `sandbox`, o sea sin el origen de Linky, sin cookies ni
  almacenamiento. Sus guiones **nunca** corren: aun con la red cerrada, el navegador deja salir datos por WebRTC y por la consulta del
  nombre al navegar. Las láminas las pasa un guion fijo de Linky, admitido por su huella (`html/player.ts`; en las que arma Linky,
  `documents/web/script.ts`). Va en un marco dentro de otro: la política de Linky admite un marco de Google y la de en medio no. La
  interfaz dice siempre, encima, que es un archivo y no Linky. Se guarda como `text/html`, clase `html`, pero la dirección del
  archivo la entrega como texto: solo se ve como página en su marco. El visor la pide de una vez, la muestra cuando cargó y terminó
  de entrar, y la esconde apenas empieza a salir: una página con muchos desenfoques no se repinta en cada cuadro de la animación.
- **Vista previa en el chat** (`chat/FileThumb.tsx`): las mismas vistas, en modo miniatura (solo la primera página, lámina, hoja o
  tramo, sin texto que elegir, sin foco ni clics) en un recuadro fijo. Se arma cuando queda cerca de la pantalla un momento y una sola
  vez, de a dos a la vez. Una página va en el mismo marco aislado, quieta y sin desenfoques ni filtros (`?ligera=1`).
- **Word** no guarda dónde termina cada página: `paginate.ts` mide el texto en pantalla y lo reparte, por ratos cortos para que se pueda
  leer mientras tanto. Las gráficas se dibujan con `shared/chartScene.ts`, el mismo pintor de los documentos de Linky.
- **Excel** llega por bloques de 200 filas y la rejilla solo dibuja las celdas a la vista. Buscar recorre todas las filas en el servidor.
- **PDF, imágenes, audio y video** se ven desde el archivo mismo, en el navegador.

## Videos de evidencia

```mermaid
sequenceDiagram
  participant P as Página
  participant W as Hilo del navegador
  participant S as Servidor
  P->>W: archivo del equipo (se lee por partes)
  W->>W: duración, tamaño, ¿pantalla o cámara?
  alt dura más que el tope
    W-->>P: se ofrece recortar; nada se sube
  end
  W-->>P: avance
  W->>W: H.264 y AAC, sin las etiquetas del original
  P->>S: solo el resultado
  S->>S: hilo aislado: duración por cuadros, tamaño, etiquetas fuera
  S-->>P: guardado y cifrado
```

- **En el navegador y no en el servidor.** Comprimir un minuto de 1080p ocupa varios núcleos, y el servidor comparte máquina y tiene 2 GB;
  además habría que subirle el original completo. El equipo de la persona suele tener un codificador de video en su tarjeta, y la red solo
  lleva el resultado. La memoria de la pestaña no crece con el peso del original: con uno de 3 GB se quedó en 163 MB. Mientras
  comprime, la página no se detiene más de 24 ms seguidos.
- **Pantalla o cámara.** Si doce colores cubren más del 40 % del cuadro es una pantalla: hasta 2560 px y 15 cuadros por segundo. Si no, hasta
  1920 px y 30 cuadros. La calidad es constante (cuantizador 28 y 33), así el peso lo decide lo que se mueve.
- **Tres intentos.** Si el navegador no maneja la calidad constante o el resultado se pasa del peso, se repite con tasa fija, y después más
  apretado y con el codificador del navegador. La resolución baja solo hasta donde el texto se lee; si ni así cabe, se dice. Firefox anuncia
  calidad constante y no la aplica: por eso se vigila el peso mientras se escribe.
- **Lo que ya viene liviano no se vuelve a comprimir**: solo se le quitan las etiquetas.
- **El servidor no le cree al navegador.** Abre el resultado con la misma librería, en el hilo aislado, y mide la duración con los cuadros
  que de verdad están, no con la cabecera. En un MP4 o MOV vacía además las cajas de etiquetas, por si alguien sube sin pasar por la interfaz.
- **Audio o video, por lo que traen sus pistas.** `tracks.ts` mira el formato de cada pista (la entrada `stsd` de un MP4, el CodecID de
  WebM y Matroska, el primer paquete de cada flujo OGG) y no la etiqueta que la nombra: en un MP4 la etiqueta se cambia sin romper nada, y
  ffmpeg, el que usan los transcriptores, sigue mostrando la imagen. Unas pocas imágenes fijas (portada, capítulos) siguen siendo audio; una
  pista que nadie reconoce no deja decidir y el archivo no entra.
- **Un audio también se mide.** Su duración sale de los cuadros (de su estructura en AIFF, AMR y WMA); sin duración medible no entra. Lo que
  se manda a transcribir tiene su propio tope y cuenta 32 tokens por segundo en el consumo del día (lo que documenta Gemini; los
  proveedores no informan tokens de audio). Cada trozo de dictado se mide sin decodificarlo, en milisegundos. Las marcas de tiempo
  también se cambian, y el transcriptor decodifica todos los paquetes: por eso vale lo mayor entre los tiempos y lo que suenan los paquetes
  (Opus por su primer byte, AAC a 1.024 muestras, MP3 cuadro por cuadro).
- **Ningún modelo lo recibe.** `describe.ts` corta antes de cualquier lectura o transcripción y solo entrega nombre, duración y peso; el
  dictado rechaza los archivos con imagen.

| Video de prueba | Antes | Después | Tiempo | Calidad (VMAF) |
|---|---|---|---|---|
| Pantalla 1080p, 1 min, Chrome | 90,6 MB | 1,9 MB | 16 s | 95 |
| La misma, Firefox | 90,6 MB | 8,5 MB | 33 s | 91 |
| Pantalla 4K, 40 s, Chrome | 200 MB | 3,9 MB | 34 s | |
| Cámara 1080p, 40 s, Chrome | 77,6 MB | 4,9 MB | 15 s | 94 |
| Pantalla 1080p, 9 min 30 s, Chrome | 577 MB | 12,4 MB | 87 s | |

Texto de 11 a 14 px reconocido por un OCR en seis cuadros: 95 % en una copia casi sin pérdida, 93 % tras Chrome y 88 % tras Firefox. Equipo con
gráficos Intel; sin codificador en la tarjeta se usa el del navegador, a tasa fija.

## Una petición a la web

```mermaid
flowchart TD
  req["Petición"] --> host{"¿Host permitido?"}
  host -->|no| r421["421"]
  host -->|"sí, fuera de /api"| spa["Interfaz"]
  host -->|"sí, ruta /api"| origen{"¿POST, PUT, PATCH o DELETE<br>con Origin permitido?"}
  origen -->|no| r403a["403"]
  origen -->|sí| publica{"¿Ruta pública?<br>health, login"}
  publica -->|sí| limite
  publica -->|no| sesion{"¿Cookie linky_sid con sesión<br>vigente y cuenta activa?"}
  sesion -->|"no, modo single y GET"| owner["Crea la sesión de owner"] --> csrf
  sesion -->|"no, en otro caso"| r401["401"]
  sesion -->|sí| csrf{"¿CSRF válido<br>en escrituras?"}
  csrf -->|no| r403b["403"]
  csrf -->|sí| rol{"¿Ruta de admin<br>y rol member?"}
  rol -->|sí| r403c["403 y auditoría"]
  rol -->|no| limite{"¿Dentro del límite de peticiones?<br>por sesión, o por IP sin sesión"}
  limite -->|no| r429["429"]
  limite -->|sí| ruta["Ruta"]
  ruta --> datos[("Store: solo filas de la persona")]
```

Los Host y Origin permitidos son `LINKY_WEB_PUBLIC_URL`, `LINKY_WEB_EXTRA_URLS` y la dirección local de escucha
(`http://<LINKY_WEB_HOST>:<puerto>`, `http://localhost:<puerto>`, `http://127.0.0.1:<puerto>`). El servidor HTTP
(`web/server/http.ts`) es el mismo en el arranque y en las pruebas.

Reglas de contraseña, bloqueo y sesión en [web/README.md](../web/README.md#cuentas-y-acceso); roles en
[ROLES-Y-PERMISOS.md](ROLES-Y-PERMISOS.md).

## Despliegue en el servidor del área

`compose.servidor.yml`; instalación y operación en [web/README.md](../web/README.md#servidor-del-área).

```mermaid
flowchart LR
  equipos(["Equipos del área<br>red interna"])
  externo(["Origen fuera de<br>redes privadas"])

  subgraph anfitrion["Servidor del área · compose.servidor.yml"]
    subgraph borde["Red borde"]
      proxy["proxy · Caddy 2.11.9<br>LINKY_SERVER_IP: 443 HTTPS, 80 → 308<br>TLS 1.2 y 1.3 · cabeceras de seguridad"]
      web["linky-web · modo multi<br>4780 sin publicar<br>Host y Origin validados"]
    end
    subgraph datos["Red datos · interna, sin salida"]
      pg[("postgres 18.7<br>Row Level Security")]
    end
    secretos[/"Secretos de Docker<br>master.key · ai.key · contraseñas"/]
    vols[("Volúmenes<br>linky-data · linky-pg-data · linky-respaldos<br>proxy-data · proxy-config")]
  end

  servicios["Azure DevOps · Ripor · Google Calendar (iCal) · proveedor de IA"]

  equipos -->|"HTTPS por nombre o IP"| proxy
  externo -.->|403| proxy
  proxy -->|"HTTP dentro de la red borde"| web
  web --> pg
  web -->|HTTPS| servicios
  secretos -.-> web
  secretos -.-> pg
  vols --- proxy
  vols --- web
  vols --- pg
```

| Capa | Control |
|---|---|
| Publicación | Puertos 443 y 80 solo en `LINKY_SERVER_IP`. En Windows, regla de firewall para `LocalSubnet`. |
| `proxy` | Origen fuera de 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, loopback o fd00::/8: 403. Host distinto del nombre o la IP del servidor: 421. HTTP: 308 a `https://LINKY_SERVER_NAME`. TLS 1.2 y 1.3 con la CA interna o el certificado del área. HSTS, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin` (la página de Linky, `same-origin-allow-popups`: [por qué](PUENTE-DE-GOOGLE.md#cómo-funciona)); sin `Server`, `Via` ni `X-Powered-By`. |
| `linky-web` | Host y Origin validados, sesión, CSRF y roles (ver [Una petición a la web](#una-petición-a-la-web)). |
| `postgres` | Solo en la red `datos`, sin puertos publicados. La web entra con el rol `linky` (sin superusuario ni `BYPASSRLS`). |
| Respaldos | `linky-web` respalda la base y los adjuntos cifrados en el volumen `linky-respaldos` (manifiesto con SHA-256, verificación, retención y prueba de restauración tras cada respaldo, sin la clave maestra). El estado y las alertas los ve el admin en **Personas → Plataforma** ([web/README.md](../web/README.md#respaldos-y-restauración)). |

### Publicada en internet

`./servidor.sh publicar` suma `compose.publicado.yml` y una regla de red (`web/scripts/red-publicada.sh`). Es para una máquina donde
otra aplicación ya ocupa el 443.

```mermaid
flowchart LR
  internet(["Internet"]) --> nat{"¿De dónde viene?<br>iptables · LINKY-PUBLICO"}
  privada(["Red privada<br>túnel IAP"]) --> nat
  nat -->|"pública, al 443"| proxy["proxy de Linky<br>IP fija · 8443"]
  nat -->|privada| docker["Reglas de Docker<br>sin cambios"] --> otra["Otra aplicación<br>80 y 443"]
  nat -.->|"pública, a otro contenedor"| nada["Sin respuesta"]
```

| Pieza | Cómo |
|---|---|
| Llevar el 443 a Linky | Cadena propia en `nat`, con el salto de primero en `PREROUTING`: las redes privadas vuelven al camino de siempre y lo demás va (DNAT) al proxy. Docker agrega su salto al final, así que el de Linky se evalúa antes |
| Dirección real | El DNAT va directo al contenedor, sin pasar por el puerto del anfitrión: Caddy ve la IP de la persona y la web cuenta los intentos con ella |
| El contenedor se recrea | La red del proxy es una /28 propia con su IP fija (`LINKY_PUBLICADO_RED`, `LINKY_PUBLICADO_PROXY`), libre en la máquina |
| Cerrar lo demás | La misma cadena en `filter`, desde `DOCKER-USER`: una conexión nueva de origen público hacia un puerto publicado que no sea el de Linky se descarta. Máximo 400 conexiones a la vez por dirección |
| Reinicios | `linky-red-publicada.service` la pone antes de que Docker arranque; un temporizador la repone cada minuto si falta. Corren una copia de root en `/usr/local/lib/linky/` |
| Certificado | Caddy por ACME con TLS-ALPN, en un sitio aparte (`web/docker/caddy/modo-*.caddy`). Los sitios internos siguen respondiendo 403 a orígenes públicos |
| Cookies | Con el prefijo `__Host-`: otro sitio de un dominio compartido como `sslip.io` no puede ponerlas |

Los tres servicios: imagen base fijada por digest, healthcheck, sin root, sistema de archivos de solo lectura, sin
capacidades y `no-new-privileges`.

## Verificación

`npm run security` (`scripts/security.ts`) corre en orden `npm audit` de la raíz y de la web, `npm run scan` y las
pruebas de seguridad del núcleo (bóveda, secretos, auditoría, PAT, URLs de organización, redirecciones) y de la web
(accesos por rol en cada ruta, sesiones, CSRF, límites, contraseñas, cifrado de la base y de los adjuntos). Falla si un
paso falla. Detalle en [CONTRIBUTING.md](../CONTRIBUTING.md#seguridad).

Las pruebas de punta a punta (`web/tests/day-e2e.test.ts` y `hours-e2e.test.ts` por la API; `ui-e2e.test.ts` y
`hours-ui.test.ts` en Chrome o Edge sin ventana)
usan el servidor web, el CLI y la interfaz compilada reales; solo el modelo y los servicios son simulados:

```mermaid
flowchart LR
  prueba["Prueba (vitest)<br>modelo simulado y determinista"] --> web["Servidor web real<br>modo multi · SQLite temporal"]
  nav["Chrome o Edge sin ventana<br>interfaz compilada"] -.->|ui-e2e| web
  web -->|"proceso hijo por persona"| cli["CLI de Linky<br>NODE_OPTIONS=--import net-guard.mjs"]
  cli -->|"dev.azure.com → 127.0.0.1"| fazure["Azure DevOps simulado<br>web/tests/e2e/fakes.ts"]
  cli -->|"ripor.co → 127.0.0.1"| fripor["Ripor simulado<br>web/tests/e2e/fakes.ts"]
  cli -.->|"otro destino o el navegador de Linky: bloqueado y anotado"| fuera(["Red real"])
```

Verifican que cada escritura llega una sola vez y con los datos aprobados, que sin aprobación (o cancelando) no se
escribe nada, que cerrar la pestaña no corta una escritura aprobada y que el día suma la jornada.
