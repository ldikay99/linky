<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/linky-logo-oscuro.svg">
    <img src="docs/assets/linky-logo.svg" alt="Linky" width="460">
  </picture>
</p>

<p align="center">
  <img alt="Node.js 26" src="https://img.shields.io/badge/Node.js-26-339933?logo=nodedotjs&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white">
  <img alt="Azure DevOps" src="https://img.shields.io/badge/Azure_DevOps-REST-0078D7?logo=azuredevops&logoColor=white">
  <img alt="Playwright" src="https://img.shields.io/badge/Playwright-navegador_de_Linky-2EAD33?logo=playwright&logoColor=white">
  <img alt="Windows · macOS · Linux" src="https://img.shields.io/badge/Windows%20·%20macOS%20·%20Linux-CLI-555?logo=gnubash&logoColor=white">
</p>

<p align="center"><b>El día de trabajo registrado en Azure DevOps y Ripor por el asistente de IA de cada persona,
con su aprobación en cada escritura.</b></p>

<p align="center">
  <a href="#qué-es">Qué es</a> ·
  <a href="#cómo-funciona">Cómo funciona</a> ·
  <a href="#interfaz-web">Interfaz web</a> ·
  <a href="#instalar">Instalar</a> ·
  <a href="#comandos-y-herramientas-mcp">Comandos</a> ·
  <a href="#configuración">Configuración</a> ·
  <a href="#seguridad">Seguridad</a> ·
  <a href="#documentación">Documentación</a>
</p>

---

## Qué es

Linky registra el día de trabajo de una persona en **Azure DevOps** (Tasks bajo sus HU, estados, horas y evidencias)
y en **Ripor** (reporte diario de horas), con sus reuniones de **Google Calendar** y sus correos de **Gmail** como
evidencia. Según el área, también publica los mensajes de inicio y cierre de jornada en **Google Chat** y toma los
commits y PRs del día como evidencia. Sirve para cualquier área, no solo para quien programa.

No usa API keys propias: el asistente de IA que la persona prefiera opera Linky, y Linky aplica las reglas (jornada,
festivos, formato, aprobación). Funciona en Windows, macOS y Linux. Para empezar: el
[manual de uso](docs/MANUAL-DE-USO.md); para operar el servidor, la [guía de administración](docs/GUIA-DE-ADMINISTRACION.md);
si algo falla, [soporte](docs/SOPORTE.md).

## Cómo funciona

Linky tiene un solo núcleo, el **CLI** (`agent/lib/cli/main.ts`), y tres formas de usarlo:

| Entrada | Quién la usa | Cómo llega al CLI |
|---|---|---|
| **CLI** | La persona o un asistente que ejecuta comandos | `npm run linky -- <comando>`; la salida es un objeto JSON |
| **Servidor MCP** | Cualquier asistente con cliente MCP (stdio) | Cada herramienta ejecuta el comando equivalente del CLI en un proceso hijo |
| **Web** | El área, desde el navegador (chat con su propio proveedor de IA) | El servidor web ejecuta el CLI por persona; las escrituras se permiten con la tarjeta **Permitir / No permitir**, según el modo de la persona |

El CLI y el MCP exponen lo mismo: cada comando tiene su herramienta MCP, salvo los inicios de sesión con navegador
visible o entrada oculta y lo que se elige una vez (`CLI_ONLY` en `agent/lib/cli/commands.ts`). La prueba
`tests/cli-contract.test.ts` verifica esa paridad.

Toda escritura sigue el mismo flujo: **preview** (lo que se enviará, con un hash) → la persona lo revisa → **apply**
con su aprobación y ese hash → Linky verifica el resultado. La persona aprueba con su "sí" al asistente o, en la web,
con la tarjeta **Permitir / No permitir** o el modo de permiso que eligió. Si el resultado queda incierto, se reconcilia antes de repetir. Componentes,
flujo de datos y módulos: [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md).

## Interfaz web

<img src="docs/assets/linky-mascota.svg" alt="Linky, la mascota de LinkTIC" width="88" align="right">

La misma Linky como chat: conectores cifrados, adjuntos con visor, dictado por voz, memoria por persona, mensajes y
automatizaciones entre personas, y aprobación de cada escritura con una tarjeta. La mascota de LinkTIC acompaña la
bienvenida y los estados vacíos. Corre en el equipo de la persona (`npm run web:install && npm run web`), en Docker
(`npm run docker:up`) o en el servidor del área (`./servidor.sh instalar`). Instalación y operación: [guía de administración](docs/GUIA-DE-ADMINISTRACION.md).

<table>
  <tr>
    <td width="50%"><img src="docs/assets/web-bienvenida.png" alt="Bienvenida de la web con la mascota de LinkTIC"><br><sub><b>Bienvenida.</b> Sugerencias para empezar; escribir, dictar o adjuntar evidencias.</sub></td>
    <td width="50%"><img src="docs/assets/web-dia.png" alt="El asistente resume el día de trabajo"><br><sub><b>El día.</b> Tasks trabajadas en Azure, horas registradas y lo que falta en Ripor.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/assets/web-aprobar-azure.png" alt="Tarjeta de aprobación de las horas en Azure DevOps"><br><sub><b>Horas en Azure.</b> Registrar horas espera tu permiso.</sub></td>
    <td><img src="docs/assets/web-aprobar-ripor.png" alt="Tarjeta de aprobación del reporte de Ripor"><br><sub><b>Reporte de Ripor.</b> Fecha, horas frente a la jornada, notas, evidencia, proyecto, tarea y transporte.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/assets/web-conectores.png" alt="Panel de conectores"><br><sub><b>Conectores.</b> Azure con PAT cifrado; estado de Google, Ripor y Google Chat.</sub></td>
    <td><img src="docs/assets/web-personas.png" alt="Panel de administración de personas"><br><sub><b>Personas</b> (admin, modo <code>multi</code>). Cuentas, roles, auditoría y accesos a secretos.</sub></td>
  </tr>
</table>

<sub>Capturas con una persona de prueba y Azure DevOps y Ripor simulados.</sub>

## Instalar

Requisitos: Node.js 26, git y Google Chrome o Microsoft Edge (el navegador de Linky para Google y los inicios de
sesión).

```bash
git clone https://github.com/ldikay99/linky.git
cd linky
npm install
```

`npm install` también activa el pre-commit que bloquea secretos (`.githooks/pre-commit` → `npm run scan`).
Para que cada persona del área haga su primer registro, la [guía de arranque](docs/ARRANQUE-AREA.md).

### Con un asistente por MCP

El repo trae la configuración: `.mcp.json` (clave `mcpServers`) y `.vscode/mcp.json` (clave `servers`). Al abrir la
carpeta, el cliente detecta el servidor `linky` y pide aprobarlo una vez. Si el cliente no lee esos archivos,
`npm run linky -- mcp-config` imprime la configuración para registrarlo. El servidor también arranca con
`npm run mcp` o `npm run linky -- mcp`.

El asistente sigue [AGENTS.md](AGENTS.md) (primeros pasos, uso diario y reglas) y las skills de `skills/`.

### Sin asistente

Conecta tus cuentas, en el orden de [AGENTS.md](AGENTS.md#primeros-pasos). No hay nada que responder:

```bash
npm run linky -- azure connect --org https://dev.azure.com/<org> --primary   # pide el PAT con entrada oculta y arma tu perfil
npm run linky -- google login                                                 # Calendar, Gmail, Chat y Ripor con Google
npm run linky -- ripor login                                                  # toma proyecto, tarea y transporte de tu último día reportado
npm run linky -- doctor                                                       # estado y arreglo de cada problema
```

`npm run linky -- profile` muestra lo que Linky sabe de ti y `profile --set '<json>'` lo corrige. Sin un día reportado en Ripor,
lo eliges con `ripor catalog` y `ripor setup`. `npm run linky -- welcome` muestra el logo y estos pasos:

<p align="center">
  <img src="docs/assets/cli-welcome.png" alt="Salida de npm run linky -- welcome en una terminal" width="640">
</p>

## Comandos y herramientas MCP

Cada comando acepta `--help`. Fechas en formato `YYYY-MM-DD`; por defecto, la fecha actual en la zona de la jornada.

| Comando | Herramienta MCP | Qué hace |
|---|---|---|
| `welcome` | `linky_welcome` | Logo y créditos |
| `doctor [--no-browser] [--only <partes>]` | `linky_doctor` | Estado de cada conexión (cuenta, vencimiento y si falta, venció o no respondió) y el comando que arregla cada problema; `--only azure,google,ripor,chat,dev,avisos` revisa solo esas |
| `day [--date] [--all] [--mail]` | `linky_day` | El día completo: Azure, reuniones, Ripor, desarrollo, borradores de chat; `fuentes` dice qué no cargó |
| `alerts` | `linky_alerts` | Ripor pendiente (día y mes), PAT por vencer, Tasks estancadas, eventos sin clasificar, navegadores huérfanos |
| `reminders [--date] [--include-today]` | `linky_reminders` | Días laborables del mes por registrar (Ripor incompleto o Azure sin cuadrar) y el texto del recordatorio; solo lectura, para programarlo ([Manual de uso](docs/MANUAL-DE-USO.md#recordatorios-del-registro-diario)) |
| `cleanup` | `linky_cleanup` | Cierra navegadores huérfanos del perfil de Linky |
| `status` | `linky_status` | Perfil configurado, PAT presente (nunca su valor), recordatorio de vencimiento |
| `profile [--deduce] [--set '<json>']` | `linky_profile` | Tu perfil, armado desde Azure: `--deduce` lo vuelve a leer y dice qué proyectos y etiquetas hay; `--set` corrige `proyecto`, `nombre`, `etiqueta`, `ocupacion`, `contexto` u `horario`, y eso ya no cambia solo |
| `secrets audit [--limit N]` | `secrets_audit` | Últimos accesos a secretos, sin valores |
| `plan --day <json>` | `azure_day_plan` | Plan del día sin escribir |
| `preview --day <json>` | `azure_day_preview` | Preview de las HU y Tasks del día |
| `apply --approve --by <quien> --snapshot <hash>` | `azure_day_apply` | Escribe el preview del día aprobado |
| `reconcile --key <clientKey>` | `azure_day_reconcile` | Verifica una escritura incierta del día |
| `drafts --day <json>` | `azure_day_drafts` | Borradores de mensajes del día |
| `azure orgs` | `azure_orgs` | Organizaciones conectadas y la principal |
| `azure projects` | `azure_projects` | Proyectos de todas las organizaciones conectadas, con lo pendiente de la persona en cada uno |
| `azure activity [--org \| --all]` | `azure_activity` | Lo que la persona cambió en Azure ese día |
| `azure hus` | `azure_hus` | HU abiertas donde colgar Tasks |
| `azure hu-permission` | `azure_hu_permission` | «Puedo crear HU» por proyecto: lo comprueba en Azure sin crear nada y lo activa o lo quita |
| `azure find [--text --type --state --person --sprint --tag --team --ids …]` | `azure_find` | Busca HU y Tasks en todo lo que el token puede leer; `--team`, lo de su equipo. Si nada coincide o un id no aparece, dice por qué |
| `azure item --id` | `azure_item` | Todo de una HU o Task: campos, Tasks, comentarios, PR y commits |
| `azure board [--sprint --person --tag --team]` | `azure_board` | Tablero del sprint con la carga de cada persona y la lista de sprints |
| `azure code [--person --days --repo]` | `azure_code` | PR creados y por revisar, y commits, en Azure Repos; con `--repo`, sus ramas, la principal y dónde subió cambios la persona |
| `azure manage preview` / `apply` | `azure_manage_preview` / `azure_manage_apply` | Crear, clonar, cambiar, asignar, mover y cerrar HU y Tasks, y crear, cambiar o borrar sprints |
| `azure team [--tag] [--all]` | `azure_team` | Quién etiqueta a un líder: HU y Tasks con su etiqueta, por persona |
| `azure ceco --topic [--internal]` | `azure_ceco` | CECO a proponer para una HU (del área o el de sus HU previas), con el título corregido si hay códigos mal formados |
| `azure fields --type` | `azure_fields` | Campos que el equipo llena, con valores permitidos y ejemplos |
| `azure style` | `azure_style` | Estilo de HU y Tasks aprobado por la persona |
| `azure task preview` / `apply` / `reconcile` | `azure_task_preview` / `azure_task_apply` / `azure_task_reconcile` | Crear una Task bajo una HU o avanzar estado, horas y evidencias de una Task |
| `azure task target --sprint` / `--approve --snapshot` | `azure_task_target` / `azure_task_target_apply` | Pone la entrega planeada (Target Date) que falta a las Tasks del sprint actual, con vista previa y aprobación |
| `azure hours` / `azure hours --apply` | `azure_hours` / `azure_hours_apply` | Propuesta de horas reales por Task y su registro |
| `azure delete --id` | `azure_delete` | Envía un work item a la papelera de Azure |
| `report hours [--sprint] [--org]` | `report_hours` | Horas del sprint por día: completadas en Azure, reportadas en Ripor, esperadas según la jornada y diferencias; solo lectura |
| `report rules [--sprint] [--org] [--leader-tags]` | `report_rules` | Cada regla del área sobre el sprint (E1, E2, E5, E7, E8, E10, A1, A3, A4, A5, A7, A8, MISMO_DIA, TARGET_SPRINT, CECO): cumple o no cumple, lo afectado y el arreglo; solo lectura |
| `report team-review [--leader-tags] [--project] [--tag] [--exclude] [--date \| --as-of] [--fresh]` | `report_team_review` | «Revisión Azure» de todo el equipo (líder y admin): por persona y proyecto, «Listas para cerrar» por líder y el texto de cada mensaje para Chat; solo lectura, no publica |
| `ripor list` | `ripor_list` | Reportes de un día |
| `ripor month [--suggest] [--solo-ripor]` | `ripor_month` | Días laborables del mes sin reporte completo, y lo que falta en Azure |
| `ripor suggest` | `ripor_suggest` | Descripción, evidencia y horas sustentadas desde Azure |
| `ripor preview` / `ripor apply` | `ripor_preview` / `ripor_apply` | Crear o editar el reporte de un día, en el proyecto que se diga o repartido en varios (`--partes`) |
| `ripor delete-preview --date --id` | `ripor_delete_preview` | Preview de borrado (se aplica con `ripor apply --delete-confirmed`) |
| `ripor reconcile` | `ripor_reconcile` | Operaciones inciertas en el journal |
| `ripor status` / `ripor session` | `ripor_status` / `ripor_session` | Perfil de Ripor, journal y sesión |
| `ripor check` / `ripor gate` | `ripor_check` / `ripor_gate` | Modo navegador guiado ([docs/BROWSER-MCP.md](docs/BROWSER-MCP.md)) |
| `calendar day` | `calendar_day` | Reuniones del día con Meet y adjuntos |
| `calendar meetings [--weeks N]` / `confirm` / `ignore` | `calendar_meetings` / `calendar_confirm` / `calendar_ignore` | Qué eventos son reuniones de trabajo; `--weeks` trae cada título de las últimas semanas una vez |
| `calendar download` | `calendar_download` | Descarga adjuntos de reuniones a `~/.linky/evidence/<fecha>/` |
| `mail day [--received \| --all]` | `mail_day` | Correos del día (enviados por defecto) |
| `dev day` / `dev repos` | `dev_day` / `dev_repos` | Commits y PRs del día; repos vinculados |
| `dev evidence [--exclude --include --only --all]` | `dev_evidence` | Qué repos cuentan como evidencia: los personales no se leen ni se muestran |
| `dev azure [--all]` / `dev add` | `dev_azure` / `dev_add` | Busca con el token de Azure los repos donde subiste cambios y los vincula; vincula otro |
| `github connect [--url …]` | — (inicio de sesión) | «Conectar con GitHub»: muestra un código y espera la autorización (ve todo lo de la cuenta); `--token` conecta con un token con entrada oculta (ve lo que el token permita). Linky solo lee: nunca crea, cambia ni borra nada en GitHub |
| `github device [--check]` | `github_device` | Lo mismo para el asistente: devuelve el código y el enlace, y revisa si ya se autorizó |
| `github status` / `github emails` | `github_status` / `github_emails` | Cuentas de GitHub y su acceso; correos con que haces commits (agregar o quitar) |
| `github disconnect` | — (configuración) | Olvida una cuenta de GitHub y su acceso |
| `chat status` / `chat read` | `chat_status` / `chat_read` | Chat de reporte y sus últimos mensajes |
| `chat draft` / `chat send` | `chat_draft` / `chat_send` | Mensaje de inicio o cierre y su envío |
| `chat reconcile [--id]` | `chat_reconcile` | Envío incierto: lee el chat y lo marca enviado o no enviado, sin publicar |
| `google status` | `google_status` | Cuentas de Google: la principal y las adicionales, qué se lee de cada una, su estado y su arreglo |
| `google disconnect --account` | `google_disconnect` | Desconecta una cuenta de Google adicional, con el sí de la persona |

Solo CLI (inicio de sesión o configuración): `azure connect|login|use|expires|logout`, `ripor login|logout|catalog|setup`,
`calendar connect|disconnect` (dirección secreta iCal: Calendar sin navegador), `google login|logout`,
`google connect|disconnect` («Continuar con Google» de la web; con `--account <correo>`, `google login` y `google disconnect` conectan y
quitan una cuenta adicional de solo lectura, y `calendar connect --extra`, solo su calendario), `chat login|disconnect|template`, `dev scan|remove` (scan: carpetas locales, solo para repos fuera de Azure),
`browser setup|status`, `mcp`, `mcp-config`.

`--org` acepta la dirección de la organización, su nombre o su etiqueta; `--project`, el nombre o una parte única de él; `--date`,
YYYY-MM-DD, DD/MM/YYYY, «hoy», «ayer» o un día de la semana («el lunes»: el último que pasó). Las herramientas MCP igual, y los ids
con «#» o «AB#».

Las herramientas de escritura (`azure_day_apply`, `azure_task_apply`, `azure_task_target_apply`, `azure_hours_apply`, `ripor_apply`,
`ripor_gate`, `chat_send`, y `azure_delete` con `approved`) exigen `approved: true` y el `snapshot` del preview.

Uso de cada servicio, con flags y reglas:

| Skill | Servicio |
|---|---|
| [skills/linky-azure-boards](skills/linky-azure-boards/SKILL.md) | Azure DevOps: conexión, HU, Tasks, día completo, horas |
| [skills/linky-ripor](skills/linky-ripor/SKILL.md) | Ripor: configuración, reporte diario, mes, corrección y borrado |
| [skills/linky-calendar](skills/linky-calendar/SKILL.md) | Google Calendar: reuniones, confirmación, adjuntos |
| [skills/linky-mail](skills/linky-mail/SKILL.md) | Gmail: correos del día |
| [skills/linky-chat](skills/linky-chat/SKILL.md) | Google Chat: inicio y cierre de jornada (opcional) |
| [skills/linky-dev](skills/linky-dev/SKILL.md) | Commits y PRs (opcional) |

## Salida del CLI

- stdout lleva un solo objeto JSON; los avisos de progreso van por stderr. `welcome` imprime texto.
- Error: `{ "ok": false, "error": "…", "siguiente": "<comando que lo arregla>" }` y código de salida 1.
- Claves comunes: `avisos`, `blockers` (impiden aplicar; código 1), `errores`, `siguiente`.
- Los valores se pasan como `--opcion valor` o `--opcion=valor`.

Contrato completo en `agent/lib/cli/output.ts`.

## Configuración

| Variable | Uso |
|---|---|
| `LINKY_DATA_DIR` | Directorio de datos (por defecto `~/.linky`; `--data-dir` lo cambia por comando). Se rechaza una ruta dentro del repo |
| `LINKY_TZ` | Zona de la jornada (por defecto `America/Bogota`) |
| `LINKY_SECRET_BACKEND` | `session` o `env`: secretos solo en la memoria del proceso. Sin valor: llavero del sistema, o la bóveda si hay `LINKY_VAULT_KEY` |
| `LINKY_VAULT_KEY` | Clave (32 bytes en base64) de la bóveda cifrada `<datos>/secrets/vault.json`, para equipos sin llavero |
| `LINKY_SECRET_NAMESPACE` | Prefijo de servicio en el llavero, para separar personas que comparten llavero |
| `LINKY_AZURE_PAT`, `LINKY_RIPOR_COOKIE` | PAT de Azure y cookie de Ripor por entorno; si están, se usan antes que lo guardado |
| `LINKY_AZURE_PAT_INPUT`, `LINKY_RIPOR_SESSION_INPUT`, `LINKY_CALENDAR_ICAL_INPUT` | PAT para `azure connect`, sesión para `ripor login --paste` y dirección iCal para `calendar connect` sin terminal interactiva; se borran del entorno al leerlas |
| `LINKY_AZURE_MODE=mock`, `LINKY_RIPOR_MODE=mock` | Dobles en memoria de Azure y Ripor (igual que `--mock`) |
| `LINKY_RIPOR_MOCK_STATE` | Con Ripor simulado: archivo JSON donde guarda sus reportes entre procesos (preview y apply de punta a punta); `applyError` simula un guardado incierto |

Variables de la web: [web/README.md](web/README.md#variables-de-entorno).

## Seguridad

- PATs y sesiones viven en el llavero del sistema (Windows Credential Manager, macOS Keychain, Secret Service) o en
  la bóveda cifrada; nunca en archivos de texto, el repo ni los logs. Cada acceso queda auditado sin el valor.
- Los datos de la persona viven en `~/.linky`, fuera del repo.
- Ninguna escritura sin preview aprobado; el hash aprobado debe coincidir con el preview vigente.
- Los mensajes de error salen sin cookies ni cabeceras de autorización.
- `npm run security` verifica todo en un comando: dependencias, secretos en el repo, accesos por rol, cifrado,
  sesiones y límites de uso ([qué cubre](CONTRIBUTING.md#seguridad)).
- Las pruebas de punta a punta registran un día completo desde el chat contra Azure DevOps y Ripor simulados, sin red
  real: cada escritura llega una sola vez y solo con aprobación ([punta a punta](CONTRIBUTING.md#punta-a-punta)).
  `npm run test:regresion` corre la regresión del registro del día por CLI, MCP y web con un resumen por escenario
  ([qué cubre](CONTRIBUTING.md#regresión-de-punta-a-punta)).

Detalle: [datos sensibles, cifrado y borrado](docs/DATOS-SENSIBLES.md), [roles y aprobación](docs/ROLES-Y-PERMISOS.md),
[permisos del PAT](docs/PERMISOS-PAT.md), [vencimiento del PAT](docs/RECORDATORIO-PAT.md).

## Documentación

| Documento | Contenido |
|---|---|
| [docs/ARRANQUE-AREA.md](docs/ARRANQUE-AREA.md) | Primer registro de cada persona del área: requisitos, instalación, primeros pasos, primer día, si `doctor` marca algo, e invitación para el chat |
| [docs/MANUAL-DE-USO.md](docs/MANUAL-DE-USO.md) | Manual para las personas del área: primer ingreso, conectar, registrar el día, aprobar, preguntas frecuentes |
| [docs/GUIA-DE-ADMINISTRACION.md](docs/GUIA-DE-ADMINISTRACION.md) | Instalación en el servidor, cuentas, roles, secretos, actualizaciones, seguridad, respaldos y monitoreo |
| [docs/SOPORTE.md](docs/SOPORTE.md) | Procedimiento de soporte: cómo reportar, diagnóstico, problemas comunes, escalamiento y tiempos |
| [AGENTS.md](AGENTS.md) | Instrucciones para el asistente: primeros pasos, uso diario, reglas |
| [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md) | Componentes, flujo de datos, módulos, despliegue |
| [docs/FUENTES-DE-DATOS.md](docs/FUENTES-DE-DATOS.md) | Qué lee, escribe y guarda Linky de cada servicio |
| [docs/DATOS-SENSIBLES.md](docs/DATOS-SENSIBLES.md) | Clasificación, cifrado, retención y borrado |
| [docs/PUENTE-DE-GOOGLE.md](docs/PUENTE-DE-GOOGLE.md) | Google y Ripor en el servidor sin navegador: puente de Apps Script, hojas de cálculo, Chat, cuotas y prueba |
| [docs/ROLES-Y-PERMISOS.md](docs/ROLES-Y-PERMISOS.md) | Roles de la web y política de aprobación de escrituras |
| [docs/MODELO-DE-DATOS.md](docs/MODELO-DE-DATOS.md) | Tablas de la web (SQLite y PostgreSQL) |
| [docs/PERMISOS-PAT.md](docs/PERMISOS-PAT.md) | PAT de Azure: creación, permisos, almacenamiento, revocación |
| [docs/RECORDATORIO-PAT.md](docs/RECORDATORIO-PAT.md) | Vencimiento del PAT y avisos |
| [docs/REFERENCIA-AZURE.md](docs/REFERENCIA-AZURE.md) | Campos y adjuntos de Azure DevOps |
| [docs/REFERENCIA-RIPOR.md](docs/REFERENCIA-RIPOR.md) | Peticiones HTTP, sesión y reglas de Ripor |
| [docs/BROWSER-MCP.md](docs/BROWSER-MCP.md) | Modo navegador guiado con un MCP de Playwright |
| [docs/ALCANCE.md](docs/ALCANCE.md) | Alcance y criterios de aceptación de la versión del área |
| [docs/PLAN.md](docs/PLAN.md) | Lo que falta por hacer y cómo debe quedar |
| [web/README.md](web/README.md) | Web: instalación, Docker, servidor del área, cuentas, variables |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Pruebas, reglas de código y cómo proponer cambios |

---

<p align="center">Creado por <b>Jonathan Contreras</b> · Licencia <a href="LICENSE">MIT</a></p>
