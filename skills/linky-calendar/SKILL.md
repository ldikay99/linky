---
name: linky-calendar
description: Leer las reuniones del día en Google Calendar (Meet, grabaciones, transcripciones, notas, fotos adjuntas, enlaces) para usarlas como evidencia en Azure DevOps y Ripor. Sin API keys, headless con la sesión de Google de Linky.
---

# Linky — Google Calendar

**Autor:** Jonathan Contreras

Usa la exportación oficial de Google Calendar con la sesión de Google del perfil de Linky (la misma de Chat y Ripor).
Si no hay sesión: `npm run linky -- google login`. En la web, con la cuenta conectada en **Conectores → Google** no hace falta
navegador (`fuente: "google"` o `"puente"`). Sin navegador o sin sesión, usa la dirección secreta en formato
iCal si la persona la conectó (`calendar connect`, o **Conectores → Google** en la web): `fuente: "ical"`.

```bash
npm run linky -- calendar day --date YYYY-MM-DD          # calendario principal de la persona
npm run linky -- calendar day --date YYYY-MM-DD --all-calendars
```

Devuelve por reunión: hora, si es recurrente, enlace de Meet, **adjuntos de Drive** (grabación `video/mp4`,
transcripción y notas `application/vnd.google-apps.document`, chat `text/plain`, **fotos** `image/*`), enlaces de la
descripción, organizador, número de asistentes y la respuesta de la persona (`ACCEPTED`, `NEEDS-ACTION`…). Las rechazadas y
canceladas no aparecen. `holidays` lista festivos si la persona tiene ese calendario.

## Varias cuentas de Google

La persona puede tener, además de la principal, otras cuentas de solo lectura (`google login --account <correo>`, o solo su calendario con
`calendar connect --extra`; en la web, **Conectores → Google → Agregar otra cuenta de Google**). Entonces cada evento trae `cuentas` (de cuáles viene) y el
día, `cuentas` con las que se leyeron. La misma reunión en dos calendarios sale **una vez**: no la sumes de nuevo.

`google status` (`google_status`) dice cuál es la **principal** (la usan Ripor, Google Chat, Drive, las hojas y todo lo que se escribe) y cuáles son
adicionales, qué se lee de cada una, su estado y su `arreglo`. Volver a conectarla: el mismo paso con que se conectó. Desconectar una:
`google disconnect --account <correo>` (`google_disconnect`), solo si la persona lo pide.

Si una cuenta tiene `ok: false`, sus reuniones **faltan**: díselo a la persona con el nombre de la cuenta y su `motivo`; nunca digas que ese día no tuvo
reuniones. Los adjuntos solo se bajan de la principal.

## Si la exportación no llega

Linky reintenta la exportación con espera creciente (unos 2 minutos como máximo). Si no llega, lee la **vista del
día** de Calendar: `fuente: "vista del día"` y `aviso` lo indican. Trae hora, título y respuesta, sin adjuntos, Meet
ni enlaces; los festivos salen del calendario de Colombia. `--day-view` usa directamente esa vista.

| Mensaje | Qué hacer |
|---|---|
| `Calendar: la sesión de Google venció…` | `npm run linky -- google login` y repetir. No reintentar antes. |
| `Calendar: Google no respondió a tiempo…` | Repetir en unos minutos. |
| `Calendar: la página de Google cambió…` | `npm run linky -- doctor` (revisa si hay actualización de Linky). |

## Reuniones confirmadas (obligatorio antes de contarlas)

No todo evento es una reunión de trabajo (pausas activas, charlas, avisos). Solo cuenta lo que la persona confirmó:

```bash
npm run linky -- calendar meetings --date YYYY-MM-DD     # confirmadas / sin confirmar / ignoradas
npm run linky -- calendar confirm --title "<texto>"      # p. ej. "Reunión de QA CRM", "Daily"
npm run linky -- calendar ignore --title "<texto>"       # p. ej. "Pausa Activa"
```

La regla aplica por texto del título (sirve para recurrentes). Lo sin confirmar se pregunta; nunca se asume.
`azure hours` y `day` solo cuentan las confirmadas.

## Descargar adjuntos

```bash
npm run linky -- calendar download --date YYYY-MM-DD [--event "<texto>"] [--only-images] [--videos] [--max-mb N]
```

Guarda en `~/.linky/evidence/<fecha>/` (fuera del repo): fotos tal cual, Google Docs (notas, transcripciones)
como PDF, chat como texto. Grabaciones solo con `--videos`. Si un archivo es del organizador y la persona no tiene
permiso, se informa "Sin acceso" (no es un error de Linky). Las **fotos** descargadas van en `evidenceImages` de la
actividad de Azure y se suben como adjunto de la Task.

## Cómo usarlo como evidencia

- **Azure**: para Tasks de reuniones/llamadas, poner en `meetingOrCallLinks` el Meet y, mejor aún, la grabación,
  transcripción o notas; las fotos adjuntas van como enlace de evidencia.
- **Ripor**: puede mencionarse la reunión en la descripción breve; la evidencia sigue siendo un solo enlace
  (HU de Azure, o la grabación/notas si el día fue principalmente esa reunión).
- Priorizar reuniones aceptadas. Las `NEEDS-ACTION` (sin responder) y eventos generales (pausas activas, charlas)
  solo se reportan si la persona confirma que asistió. Nunca inventar asistencia.
