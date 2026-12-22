---
name: linky-ripor
description: Registrar las horas diarias en Ripor (https://ripor.co/u/horas) por HTTP con la sesión de la persona, con preview, aprobación y journal. Navegador solo para iniciar sesión.
---

# Linky — Ripor

**Autor:** Jonathan Contreras

URL: **https://ripor.co/u/horas**. Comandos: `npm run linky -- ripor …` o las herramientas MCP `ripor_*`. Detalle
técnico en `docs/REFERENCIA-RIPOR.md`.

## Cómo funciona

- El CLI envía las mismas peticiones que el formulario web, con la sesión guardada de la persona. Sin navegador.
- `ripor login` entra con la sesión de Google del navegador de Linky (`google login`) sin abrir ventana; si no alcanza,
  abre una ventana que se cierra sola al iniciar sesión. Si la sesión vence, el CLI la renueva sin ventana; si no
  puede, pide `ripor login`.
- Alternativa sin navegador: `ripor login --paste` (la persona pega, con entrada oculta, la cabecera `cookie` de
  ripor.co o la petición copiada como cURL; sin terminal, `LINKY_RIPOR_SESSION_INPUT`).
- En el servidor del área no se abre un navegador: la persona conecta en **Conectores → Ripor** y el servidor mantiene la sesión.
- Nunca pidas, leas, copies ni guardes cookies o tokens en el chat, el repo, archivos o logs. Si la persona los pega en
  el chat, dile que cierre sesión en ripor.co para invalidarlos.

## Configuración (una vez)

`npm run linky -- ripor login` basta: el proyecto de área, la tarea y el transporte se toman del último día reportado.

Solo si no hay un día reportado, o la persona pide cambiarlo:

1. `npm run linky -- ripor catalog --recent` (o `--from-date <YYYY-MM-DD>`; sin reporte previo, `ripor catalog`): IDs exactos de
   proyecto, tarea y transporte, guardados en `ripor-setup-answers.json`.
2. Que elija (nunca copies valores de otra persona ni de ejemplos):
   - **Proyecto de área** de Ripor (el de su área o contrato), distinto de los proyectos de Azure.
   - **Tarea**: "Tarea Personalizada" salvo que pida otra.
   - **Transporte por defecto**: 🚗 Vehículo particular · 🏍️ Moto particular · 🚌 Transporte público · 🚲 Bicicleta ·
     🛴 Patineta eléctrica · 🚶 Caminata · 🚗 Carro Compartido · 📱 Apps de movilidad (Uber, Picap, etc.) ·
     🏠 Trabajo Remoto. Usa el texto exacto en `--transporte`.
3. `npm run linky -- ripor setup --answers <ripor-setup-answers.json> --project "<proyecto>" --transporte "<transporte>" [--task "<tarea>"]`

## Registro diario

1. Fecha: el día en Colombia (`LINKY_TZ` la cambia), o el que indique la persona ("con lo de ayer"). Sin fechas
   futuras; fines de semana y festivos no van en Ripor (ver abajo).
2. `npm run linky -- ripor list --date <día>`: si ya hay reporte, se corrige con `--update`, no se duplica.
3. Lo hecho: `npm run linky -- azure activity --date <día>` (`--all` si trabaja en varias organizaciones).
4. Atajo: `npm run linky -- ripor suggest --date <día>` propone descripción (desde Azure), evidencia (HU padre más
   frecuente o un PR) y horas sustentadas, con avisos si Azure no cubre la jornada: pregunta, no inventes. Si la persona
   está en varios proyectos de Ripor, trae `proyectos` (dedicación y horas) y `tareas` (HU, etiquetas y horas de cada una).
   `ripor preview --auto --date <día>` arma el preview con esa sugerencia; lo explícito (`--notes`, `--evidence`,
   `--sustained`) tiene prioridad.
5. Preview manual:
   ```bash
   npm run linky -- ripor preview --notes "<descripción>" --evidence <url> --sustained <horas sustentadas en Azure>
   # opcionales: --date YYYY-MM-DD --hours N --project "<proyecto>" --transporte "<texto>" --task "<texto>" --update <reportId>
   ```
   - Descripción breve, en pasado, que resuma el trabajo real: 50 a 500 caracteres, sin fechas.
   - Evidencia (Ripor la exige): **un** enlace real que abra, sin credenciales: la HU o una Task, un Meet, un PR, un documento o el
     que dé la persona. Si no da uno, `ripor preview` pone el de su HU o Task de ese día y lo dice en `avisos`.
   - Horas: la jornada (8,5 de lunes a jueves y 8 el viernes) o las que diga la persona, sumando todos los reportes del día.
     Con menos se guarda igual: dile lo que falta, que sale en `avisos`, sin frenarla.
   - Varios proyectos el mismo día: `--partes '[{"proyecto":"…","horas":N,"notas":"…","evidencia":"<url>"}, …]'`. Reparte según lo
     que diga la persona o según la HU y las etiquetas de sus Tasks; la dedicación es una guía, no lo trabajado. Sin
     `evidencia`, va el único enlace que dio la persona o el de su Task de ese proyecto. Muestra todos
     los reportes juntos: es una sola aprobación.
6. Muestra `mostrarAlUsuario` y pide aprobación explícita.
7. Aplica con el hash del preview aprobado:
   ```bash
   npm run linky -- ripor apply --preview <out> --approve --by <persona> --snapshot <hash>
   ```
   Si se generó otro preview después, el hash no coincide y no se aplica nada.

## Mes completo y festivos

```bash
npm run linky -- ripor month [--month YYYY-MM] [--suggest] [--solo-ripor]
```

Los días de `dias` y `resumen` son de Ripor; `azure` trae aparte lo que falta en Azure con la misma regla que `reminders`.
Si preguntan por Ripor y en Azure falta algo, dilo (`--solo-ripor` no lo lee).

- Laborable: lunes a viernes que no es festivo de Colombia (calculados sin red) ni `extraHolidays` del perfil.
  Sábados, domingos y festivos no se exigen ni se llenan; si hay horas reportadas ahí, salen como `extra` y se
  respetan.
- Ripor recibe hasta 8,5 h de lunes a jueves y 8 h el viernes, sumando los reportes del día, y no lleva fines de semana ni
  festivos. Si la persona trabajó más: en Ripor va hasta el tope, en Azure van todas sus horas y lo extra lo acuerda con su líder.
- `--suggest` propone el reporte de cada día pendiente; para cada uno: `ripor preview --auto --date <día>`.
- `report hours [--sprint <nombre>]` compara por día las horas de Azure (CompletedWork de las Tasks del sprint) con las de
  Ripor y con la jornada, y marca los días que faltan o no cuadran. Solo lectura; no corrige nada.

## Corregir o borrar

- Corregir: `ripor preview --update <reportId> …` (antes/después) → aprobación → `ripor apply`.
- Al editar, la columna visible `evidencia` conserva la de la creación (`ripor list` lo indica). Cambiar la evidencia
  visible exige borrar y crear, con aprobación.
- Borrar, solo si la persona lo pide con fecha e id: `ripor delete-preview --date <fecha> --id <reportId>` →
  confirmación aparte → `ripor apply --approve --delete-confirmed --by <persona> --snapshot <hash>`. Nunca borrar y
  crear como atajo sin permiso.

## Si algo queda incierto

El CLI relee el día tras cada escritura. Si no cuadra o la red falló durante el envío, el journal queda `unknown` y
bloquea nuevos envíos: `npm run linky -- ripor reconcile` → comparar con lo que hay en Ripor →
`ripor reconcile --id <journalId> --status ok|failed`. No repitas el envío a ciegas.

## Qué no hacer

- Inventar horas, tareas, evidencias o IDs.
- Usar el proyecto de Azure como proyecto de área de Ripor.
- Aplicar sin la aprobación de la persona sobre el preview vigente.
- Guardar o mostrar cookies o tokens.

Modo navegador guiado como alternativa manual: `docs/BROWSER-MCP.md`.
