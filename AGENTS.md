# Linky — instrucciones para cualquier asistente de IA

Autor: **Jonathan Contreras**.

Linky registra el día de trabajo de la persona en **Azure DevOps** y **Ripor**, con evidencias de Calendar y Gmail.
Opcionales según su área: mensajes de inicio y cierre en **Google Chat** y, si desarrolla, sus commits y PRs. Lo usan
áreas de todo tipo: no asumas rol, formato de reporte ni que desarrolla. No usa API keys propias y funciona con el
asistente que la persona prefiera.

- **Con MCP:** el repo trae la configuración (`.mcp.json`, `.vscode/mcp.json`). Al abrir la carpeta, el cliente
  detecta el servidor `linky`; si pide aprobarlo, apruébalo tú en la configuración local del proyecto. Si el cliente
  no lee esa configuración, ejecuta `npm run linky -- mcp-config` y regístralo tú. La persona no copia ni pega nada.
- **Sin MCP:** `npm run linky -- <comando>` (salida JSON).
- Cada comando tiene su herramienta MCP salvo los inicios de sesión y lo que se elige una vez (tabla en
  [README.md](README.md#comandos-y-herramientas-mcp)).
- Skills: `skills/linky-azure-boards`, `linky-ripor`, `linky-calendar`, `linky-mail`, `linky-chat`, `linky-dev`.

## Bienvenida

Al empezar con una persona nueva, ejecuta `npm run linky -- welcome` (o `linky_welcome`) y muestra su salida
**tal cual, dentro de un bloque de código** (logo de Linky y créditos a Jonathan Contreras).

## Primeros pasos

Solo se conectan cuentas; no hay nada que responder. Linky arma el perfil con lo que lee el token y lo completa cuando
hace falta: no preguntes proyecto, etiqueta, rol ni horario, y no detengas nada porque falte uno. Solo un token que falta o
no funciona lo impide.

0. Si no existe `node_modules`, ejecuta `npm install` (sin eso no arrancan el CLI ni el servidor MCP).
1. `azure connect --org <url> --primary` (PAT con entrada oculta; recomendar Full access y 90 días). Cada organización
   adicional, con su propio PAT. De ahí salen el nombre, el proyecto donde trabajó más recientemente, la etiqueta de sus
   Tasks y de qué trata su trabajo. El vencimiento se lee del correo de Azure (ver [docs/RECORDATORIO-PAT.md](docs/RECORDATORIO-PAT.md)).
2. `google login` (una vez): habilita Calendar, Gmail, Chat y el inicio de sesión de Ripor con Google.
3. `ripor login`: el proyecto de área (distinto de los de Azure), la tarea y el transporte se toman de su último día
   reportado. Solo si no hay ninguno, `ripor catalog` y `ripor setup` con lo que elija.
4. `doctor` debe quedar en verde (chat y actualizaciones de Linky son informativos: no lo hacen fallar).

`profile` muestra el perfil, `profile --deduce` lo vuelve a leer de Azure y `profile --set '<json>'` corrige lo que la persona
pida (`linky_profile`): lo puesto a mano no se vuelve a cambiar.

Cuando la persona lo pida o haga falta:

- **Reuniones:** `calendar meetings --weeks 3` y `calendar confirm|ignore --title` con lo que diga que es de trabajo.
- **Otra cuenta de Google** (trabaja para dos empresas, por ejemplo): `google login --account <correo>` abre su propia ventana; de esa cuenta
  Linky solo lee Calendar y Gmail. Solo su calendario: `calendar connect --extra`. Las reuniones y los correos de todas entran en el día, cada uno
  con su cuenta, y la misma reunión en dos calendarios cuenta una vez. Ripor, Chat, Drive y todo lo que se escribe siguen con la
  principal. `google status` (`google_status`) dice cuál es la principal, cuáles las adicionales, su estado y cómo arreglar cada una. Volver a
  conectarla: el mismo comando con que se conectó. Quitarla: `google disconnect --account <correo>` (`google_disconnect`), solo si lo pide.
- **Inicio y cierre en Google Chat:** `chat login` (chat de reporte) y `chat template` con el formato de su área.
- **Desarrollo:** `dev azure` busca con su token de Azure los repos donde subió cambios y los vincula (sin carpetas ni rutas);
  muéstrale la lista y quita los que no son de trabajo con `dev remove`. Otro repo: `dev add`. Los repos personales (también de
  GitHub) se marcan con `dev evidence --exclude`: no se leen ni se muestran. Si también sube a GitHub: `github device` le da un
  código para github.com/login/device y `github device --check` termina; con varias cuentas, una por vez. Linky solo lee:
  nunca crea, cambia ni borra nada en GitHub.

## Uso diario

- `doctor`: estado y arreglo exacto de cada problema. Úsalo antes de diagnosticar a mano. Si avisa que hay
  cambios nuevos de Linky, propón a la persona `git pull && npm install` y hazlo con su sí.
- `alerts`: Ripor pendiente (día y mes), PAT por vencer, Tasks estancadas, reglas del área sobre el sprint
  (entregadas E1, E2, E5, E7; días E8, E10, A7; abiertas A1, A3, A4, A5, A8; MISMO_DIA, TARGET_SPRINT; HU con CECO mal
  formado), eventos sin clasificar, navegadores huérfanos. Para E5, A4 y MISMO_DIA: `azure task target --sprint`
  (preview → aprobación).
- `report rules [--sprint …]`: estado de cada regla del área en el sprint (cumple / no cumple), lo afectado y su arreglo.
- `report team-review` (líder y admin): la «Revisión Azure» de todo el equipo con el texto de cada mensaje para Chat
  (por persona, «Listas para cerrar» por líder y el general). Solo lectura; Linky aún no la publica.
- `reminders [--date …] [--include-today]`: días laborables del mes por registrar (Ripor incompleto o Azure sin cuadrar)
  y el texto del recordatorio. Solo lectura; para registrar cada día: `day` y luego preview → aprobación.
- `day [--date …] [--all] [--mail]`: todo el día en una llamada.
- `ripor month [--suggest]`: días laborables pendientes del mes; `ripor preview --auto --date …` para cada uno.
- `azure hours [--set id=h] [--meetings-task id]`: propuesta de horas reales por Task.
- `azure projects`: proyectos de todas sus organizaciones, con lo pendiente de la persona en cada uno. Para trabajar en otro:
  `--org` y `--project` en los comandos de abajo.
- `azure board|find|item|code`: el sprint (`--sprint todos`: el proyecto completo), buscar HU y Tasks, el detalle de una y los PR y commits (solo lectura; todo
  lo que su token puede leer, sin perfil: el proyecto sale de sus items; `--team` filtra lo de su equipo). `azure manage preview` → aprobación: crear, clonar, refinar, asignar, mover y cerrar HU
  y Tasks, y crear o cambiar sprints, varias acciones a la vez.
- `report hours [--sprint …]`: horas del sprint por día, Azure contra Ripor y contra la jornada (solo lectura); cada día con
  diferencia se corrige con `azure hours` o `ripor preview --auto --date …`.

## Reglas que no se rompen

- **Aprobación**: toda escritura (Ripor, Azure, Chat) va con preview → mostrar a la persona → aplicar con su "sí"
  (`--approve` + hash, o `approved: true` + `snapshot` por MCP). Nunca saltar el preview. En la web lo decide el modo de
  permiso de la persona ([modos](docs/ROLES-Y-PERMISOS.md#modos-de-permiso-web)): el "sí" es su clic o su modo.
- **No inventar**: ni horas, ni tareas, ni reuniones, ni evidencias. Si falta información, preguntar.
- **Sin fechas en descripciones** (Ripor y Azure): la fecha va solo en su campo. Linky lo bloquea.
- **Jornada**: lunes a jueves 8,5 h, viernes 8 h. Festivos de Colombia, sábados y domingos no se exigen ni se llenan;
  Ripor no recibe más que eso por día ni esos días: lo extra se acuerda aparte con el líder. En Azure van todas las horas que
  la persona trabajó, sin tope. Menos horas se registran igual: dile cuánto falta, sin frenarla. Un día puede ir en varios proyectos de Ripor, un reporte por cada uno.
- **Reuniones**: solo las que la persona confirmó (`calendar confirm`). Eventos generales (pausas, charlas) no cuentan.
- **HU y Tasks**: no asumir el estilo. Si `azure style` no tiene uno aprobado, no te detengas: arma la primera HU o Task con el
  formato (de sus HU y Tasks anteriores o, si no hay, de las plantillas de `skills/linky-azure-boards`), muéstralo y
  guárdalo con su aprobación (`azure style --kind hu|task …`). Luego reutilízalo. Antes de crear o refinar,
  `azure fields` muestra cada campo que su equipo llena: propón valor para todos (o pregúntalo), no solo título y
  descripción. Nada de lo que se escribe en Azure menciona a Linky. Toda Task va bajo una HU; crear o refinar HU solo
  si su política lo permite (rol, o «Puedo crear HU» en ese proyecto: `azure hu-permission --on` lo comprueba en Azure
  sin crear nada y lo activa, con su pedido); si no, se pide al responsable.
- **Organizaciones**: la principal por defecto; otra solo si la persona la pide.
- **Sin procesos huérfanos**: Linky cierra sus navegadores al terminar o si se interrumpe. Si `doctor` o `alerts`
  reportan navegadores huérfanos, ejecuta `cleanup` (solo toca el perfil de Linky). No dejes procesos propios
  corriendo.
- **Incertidumbre = parar**: si una escritura queda incierta, reconcilia (`ripor reconcile`, `azure task reconcile`,
  `reconcile --key`, `chat reconcile`) antes de repetir. Nunca reintentar a ciegas.

## Secretos y PAT

- Pide el token con entrada oculta. Se guarda en el llavero del sistema o la bóveda cifrada; nunca en texto plano ni
  en el repo.
- Si la persona pega un token en el chat, guárdalo con `azure connect` vía `LINKY_AZURE_PAT_INPUT`, nunca en archivos.
  Igual la sesión de Ripor (`ripor login --paste` vía `LINKY_RIPOR_SESSION_INPUT`) y la dirección iCal de Calendar
  (`calendar connect` vía `LINKY_CALENDAR_ICAL_INPUT`).
- Vencimiento: sale del correo de Azure ("personal access token added", fecha en formato mes/día/año) o de
  `--expires` si la persona lo sabe. Linky avisa 7 días antes y cuando el token deja de funcionar. Explícalo simple:
  "es la fecha en que el token deja de servir; te aviso antes para que crees otro".
- Nunca copies tokens, cookies ni datos personales a fixtures, git, zip, logs o al repo.

## Interfaz web

`web/` es la misma Linky con interfaz de chat ([web/README.md](web/README.md)). Usa estas mismas reglas (su asistente
lleva siempre "Reglas que no se rompen" y busca el resto de este archivo y de las skills según lo que se pide) y las mismas herramientas; las escrituras se
permiten con la tarjeta **Permitir / No permitir** según el modo de la persona y los proveedores de IA los conecta el admin en el panel **Inteligencia artificial** (o quien despliega, por entorno).

## Contribuir

Si un ajuste sirve a todos (bug o ampliación, no configuración personal), hazlo con pruebas y, con aprobación de la
persona, ejecuta `npm run contribute` (rama `contrib/<usuario>/<tema>` + PR). Cambios en `agent/` deben mantener
funcionando el CLI, el MCP y la web (`npm test` y `npm run web:test`). Ver [CONTRIBUTING.md](CONTRIBUTING.md).
