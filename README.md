<p align="center">
  <img src="docs/assets/linky-logo.svg" alt="Linky" width="460">
</p>

<p align="center">
  <img alt="Node.js 26" src="https://img.shields.io/badge/Node.js-26-339933?logo=nodedotjs&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white">
  <img alt="Azure DevOps" src="https://img.shields.io/badge/Azure_DevOps-REST-0078D7?logo=azuredevops&logoColor=white">
  <img alt="Playwright" src="https://img.shields.io/badge/Playwright-navegador_de_Linky-2EAD33?logo=playwright&logoColor=white">
  <img alt="Windows · macOS · Linux" src="https://img.shields.io/badge/Windows%20·%20macOS%20·%20Linux-CLI-555?logo=gnubash&logoColor=white">
</p>

<p align="center"><b>Tu trabajo en Azure DevOps y tu reporte diario en Ripor, hechos por tu asistente de IA.</b><br>
Sin abrir el navegador cada día. Sin inventar horas. Con tu aprobación en cada cambio.</p>

---

## ¿Qué es Linky?

Trabajas en **Azure DevOps**, a veces en varias organizaciones a la vez (la de tu empresa y la de un cliente o consorcio). Al final del día tienes que reportar tu jornada en **Ripor**: proyecto de área, horas exactas, una descripción breve, evidencia y medio de transporte.

Linky es un **CLI con skills y servidor MCP** que cualquier asistente de IA puede usar para hacer ese trabajo por ti:

- **Lee lo que hiciste** en Azure DevOps (tareas creadas, estados, horas completadas, comentarios) en todas tus organizaciones.
- **Crea y actualiza tus Tasks** bajo tus HU, con los campos que llena tu equipo, tu estilo aprobado y evidencias (enlaces, commits y capturas adjuntas), y las avanza de planeación a entregado; respeta quién puede crear o cerrar qué.
- **Llena tu reporte de Ripor** con un resumen breve de ese trabajo, la evidencia correcta y las horas de tu jornada; y si algo salió mal, lo **edita, borra o recrea**.
- **Toma tus reuniones de Google Calendar como evidencia**: enlace de Meet, grabación, transcripción, notas y fotos adjuntas (descargables para adjuntarlas en Azure).
- **Revisa tus correos del día** (Gmail) como evidencia de lo que enviaste.
- **Te pone al día con el mes**: detecta los días laborables sin reportar en Ripor (respetando festivos de Colombia y fines de semana) y te propone cada reporte.
- **Propone tus horas reales en Azure** por Task, a partir de lo que hiciste y de las reuniones que confirmaste.
- **Te avisa a tiempo**: Ripor pendiente, PAT por vencer, Tasks estancadas.

**Opcional**, según cómo trabaje tu área:

- **Mensaje de inicio y cierre de jornada** en el chat de Google Chat de tu equipo, con el formato de tu área y el texto que tú apruebes. Si tu equipo no reporta así, no lo configures.
- **Commits y PRs del día como evidencia** (Azure Repos y GitHub), solo si desarrollas.

Linky sirve para cualquier área, no solo para quien programa. Lo esencial es Azure DevOps y Ripor; Google Chat, Calendar, Gmail y los commits son complementos que activas solo si te sirven.

Son comandos locales, con una interfaz web opcional. Funciona igual en **Windows, macOS y Linux**, y **no necesita API keys**: lo usas con el asistente de IA que prefieras.

## Cómo funciona

1. **Conectas tus cuentas una sola vez.** Azure con PAT (recomendado) o iniciando sesión en el navegador; Ripor iniciando sesión con tu cuenta de Google. El navegador se abre solo para eso y se cierra solo.
2. **Desde ahí no se abre ninguna ventana.** Azure y Ripor van por petición directa; Calendar, Gmail y Chat, por el navegador de Linky sin ventana.
3. **Cada cambio pasa por un preview** con lo que se enviará (antes/después) y un hash. Nada se escribe sin tu aprobación sobre ese preview exacto.
4. **Linky verifica después de escribir.** Si algo no cuadra, se detiene y te pide reconciliar en lugar de repetir a ciegas.

Diagramas de componentes y del flujo de escritura: [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md).

## Reglas que respeta

| Ripor | |
|---|---|
| Jornada | **8,5 h** de lunes a jueves, **8 h** los viernes, sumando todos los reportes del día. Nunca más. |
| Menos horas | Solo si tú lo pides explícitamente para esa fecha. |
| Fechas | Hoy en Colombia (`LINKY_TZ` la cambia). Sin fechas futuras. Fines de semana y festivos solo si trabajaste y lo pides. |
| Proyecto | El **proyecto de tu área** en Ripor, que no es lo mismo que tus proyectos de Azure. |
| Tarea | "Tarea Personalizada" por defecto. |
| Descripción | Breve: resumen en pasado de tu trabajo real; 50 a 500 caracteres. |
| Evidencia | Un enlace real que abra (tu HU o Task de Azure, un PR, un documento). |
| Transporte | El tuyo por defecto (trabajo remoto, moto, transporte público…), con cambio puntual por día. |

| Azure DevOps | |
|---|---|
| Organizaciones | Una **principal** (default) y las secundarias que quieras, cada una con su credencial. |
| Estados | Planeación → en curso → entregado. **Cerrar** solo con tu intención explícita y una aprobación aparte. |
| Horas | Reales; la estimación se separa de lo trabajado. Nada inventado. |

## Empezar

Requisitos: **Node.js 26** y Google Chrome o Microsoft Edge (para el navegador de Linky).

```bash
git clone https://github.com/ldikay99/linky.git
cd linky
npm install
```

**1. Conecta Azure DevOps** (tu organización principal primero):

```bash
npm run linky -- azure connect --org https://dev.azure.com/<tu-org> --primary   # pide el PAT oculto
npm run linky -- azure connect --org https://dev.azure.com/<otra-org>           # opcional: más organizaciones
npm run linky -- azure login --org https://dev.azure.com/<tu-org>               # alternativa sin PAT
npm run linky -- azure orgs                                                     # ver cuáles quedaron
```

**2. Conecta Ripor:**

```bash
npm run linky -- ripor login                                  # abre el navegador; inicias sesión; se cierra solo
npm run linky -- ripor catalog --from-date <un día que ya reportaste>
npm run linky -- ripor setup --answers ~/.linky/ripor-setup-answers.json --project "<proyecto de tu área>" --transporte "🏠 Trabajo Remoto"
```

**3. Conecta Google** (opcional): `npm run linky -- google login` (una vez). Con esa sesión se leen tus reuniones de Calendar (`calendar day`) y tus correos, y Ripor entra con Google sin abrir ventana. Si tu equipo reporta inicio y cierre de jornada en Google Chat, `chat login` elige ese chat (opcional).

**4. Revisa que todo esté conectado:** `npm run linky -- doctor` (dice exactamente qué falta y cómo arreglarlo).

**5. Dile a tu asistente:** *"registra mi día en Ripor con lo que hice ayer en Azure"*. Por debajo hará algo así:

```bash
npm run linky -- alerts                                    # qué está pendiente (hoy, el mes, PATs, Tasks)
npm run linky -- day                                       # todo el día en una llamada: Azure, reuniones, Ripor (y chat si lo usas)
npm run linky -- ripor month --suggest                     # días del mes sin reportar, con propuesta para cada uno
npm run linky -- azure hours                               # propuesta de horas reales por Task
npm run linky -- azure task preview --parent <HU> --title "…" --description "…"   # Task nueva bajo una HU
npm run linky -- azure task preview --id <Task> --state entregado --hours 2 --image captura.png   # estado, horas, evidencia
npm run linky -- azure task apply --approve --snapshot <hash>   # escribe la Task aprobada
npm run linky -- preview --day dia.json                     # HU y Tasks de todo el día (preview; luego apply con el hash)
npm run linky -- azure activity --date 2026-11-04          # qué hiciste (usa --all para todas tus organizaciones)
npm run linky -- ripor list                                # qué hay reportado hoy
npm run linky -- ripor preview --auto                      # descripción, evidencia y horas sugeridas desde Azure
npm run linky -- ripor apply --preview <archivo> --approve --by <tú> --snapshot <hash>
```

Para corregir: `ripor preview --update <id>` (muestra antes/después). Para borrar: `ripor delete-preview` más una confirmación aparte.

## Para asistentes de IA

**Recomendado: MCP.** Linky expone sus herramientas por el Model Context Protocol, así tu asistente las usa con
parámetros tipados en vez de componer comandos. **Ya viene configurado en el repo** (`.mcp.json` y `.vscode/mcp.json`):
al abrir la carpeta, tu asistente detecta el servidor `linky` y solo hay que aprobarlo una vez (tu IA puede hacerlo).
Si tu cliente no lee esa configuración, `npm run linky -- mcp-config` imprime la configuración para registrarlo.

Todo lo que hace el CLI tiene herramienta MCP, salvo los inicios de sesión con navegador visible y la configuración del
onboarding. Las escrituras `azure_day_apply`, `azure_task_apply`, `azure_hours_apply`, `ripor_apply`, `ripor_gate` y `chat_send`
exigen `approved: true` y el hash del preview;
`azure_delete`, `approved: true`. Cada herramienta tiene tiempo máximo y Linky cierra todos sus procesos al terminar: no deja navegadores ni
procesos zombis (y `npm run linky -- cleanup` limpia si algo quedó colgado).

También puedes cargar las skills; contienen el flujo completo, las reglas y qué preguntar:

- [`skills/linky-azure-boards/SKILL.md`](skills/linky-azure-boards/SKILL.md): Azure DevOps.
- [`skills/linky-ripor/SKILL.md`](skills/linky-ripor/SKILL.md): Ripor.
- [`skills/linky-chat/SKILL.md`](skills/linky-chat/SKILL.md): mensajes de inicio y cierre en Google Chat (opcional).
- [`skills/linky-calendar/SKILL.md`](skills/linky-calendar/SKILL.md): Google Calendar.
- [`skills/linky-mail/SKILL.md`](skills/linky-mail/SKILL.md): Gmail.
- [`skills/linky-dev/SKILL.md`](skills/linky-dev/SKILL.md): commits y PRs (opcional).
- [`AGENTS.md`](AGENTS.md): reglas comunes.

## Contribuir

¿Tu IA corrigió un bug o amplió algo que le sirve a todos? Con tu aprobación, `npm run contribute` valida todo, crea tu
rama `contrib/<tu-usuario>/<tema>` y abre un PR. El mantenedor lo revisa antes de integrarlo. Detalle en
[CONTRIBUTING.md](CONTRIBUTING.md).

## Seguridad

- **Tus credenciales nunca salen de tu equipo.** PATs y sesiones viven en el llavero del sistema (Windows Credential Manager, macOS Keychain, Secret Service en Linux). Nada en el repo, en archivos de texto ni en logs.
- Clonar este repo no da acceso a la cuenta de nadie: cada persona conecta las suyas.
- `npm install` activa un **pre-commit** que bloquea commits con PATs, cookies de sesión o tokens (`npm run scan`).
- Si alguna vez pegas un token en un chat, revócalo y crea otro.

## Interfaz web

Linky también tiene una interfaz web tipo chat: conectores cifrados, evidencias con visor (imágenes, PDF, Word,
Excel), dictado por voz y aprobación con un clic. `npm run web:install && npm run web`, o en Docker con
`npm run docker:up`. Para el área, en el servidor compartido con HTTPS: `npm run servidor:up`. Detalles en
[web/README.md](web/README.md).

## Documentación

[Arquitectura](docs/ARQUITECTURA.md) · [Referencia Ripor](docs/REFERENCIA-RIPOR.md) · [Referencia Azure](docs/REFERENCIA-AZURE.md) · [Permisos del PAT](docs/PERMISOS-PAT.md) · [Vencimiento del PAT](docs/RECORDATORIO-PAT.md) · [Modo navegador guiado](docs/BROWSER-MCP.md)

Web del área: [Alcance](docs/ALCANCE.md) · [Roles y permisos](docs/ROLES-Y-PERMISOS.md) · [Fuentes de datos](docs/FUENTES-DE-DATOS.md) · [Datos sensibles](docs/DATOS-SENSIBLES.md) · [Modelo de datos](docs/MODELO-DE-DATOS.md)

## Desarrollo

```bash
npm test           # suite con servicios simulados (sin cuentas reales)
npm run web:test   # pruebas de la web
npm run typecheck
npm run scan       # busca secretos en el árbol
npm run demo:mock  # flujo Azure offline
npm run demo:ripor # flujo Ripor offline
```

El CI corre en Windows, macOS y Linux.

---

<p align="center">Creado por <b>Jonathan Contreras</b> · Licencia <a href="LICENSE">MIT</a></p>
