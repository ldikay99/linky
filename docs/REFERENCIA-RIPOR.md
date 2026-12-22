# Referencia Ripor

URL: https://ripor.co/u/horas. Uso paso a paso en [skills/linky-ripor](../skills/linky-ripor/SKILL.md).

## Modos

| Modo | Para qué | Navegador |
|------|----------|-----------|
| HTTP (por defecto) | Listar, crear, editar y borrar reportes | Solo para iniciar sesión |
| Navegador guiado (`ripor check`, `ripor gate`) | Alternativa manual con un MCP de Playwright ([BROWSER-MCP.md](BROWSER-MCP.md)) | Sí |
| `--mock` o `LINKY_RIPOR_MODE=mock` | Pruebas sin red | No |

## Peticiones

Las mismas que hace el formulario web (SvelteKit), en `agent/lib/ripor/http/`:

| Acción | Petición | Campos clave |
|--------|----------|--------------|
| Leer día | `GET /u/horas/getReport?date=YYYY-MM-DD` | — |
| Catálogo y mes | `GET /u/horas/__data.json` (formato devalue) | proyectos, tareas, `reports` del mes, `totalhoursPerUser` |
| Crear | `POST /u/horas?/create` (`x-sveltekit-action: true`) | `notes`, `date`, `project_id`, `code`, `hours`, `analytic_account_id`, `reports=[]`, `currentMonth`, `totalhours`, `report_task_id`, `evidencia`, `medio_transporte` |
| Editar | `POST /u/horas?/update` | `id`, `date`, `hours`, `code`, `notes`, `report` (objeto original), `reportDate`, `reports`, `report_task_id`, `evidencia`, `medio_transporte` |
| Borrar | `POST /u/horas?/delete` | `id`, `personal_id` (user_id del reporte) |

Respuesta de las acciones: `{ type: "success" | "failure" | "redirect" | "error", data }`. Una redirección al login,
un 3xx o HTML significan sesión vencida. Una respuesta de `getReport` que no se reconoce es un error, nunca un día
vacío.

`project_id`, `analytic_account_id` y `code` son distintos entre sí; salen de un reporte real
(`ripor catalog --from-date`) o del catálogo de la página, nunca de ejemplos.

Al editar, Ripor guarda la evidencia nueva en `evidence`, pero la columna visible `evidencia` conserva la de la
creación (`ripor list` lo indica). Cambiar la evidencia visible exige borrar y crear.

## Sesión

- `ripor login`: usa el navegador de Linky (perfil compartido con `google login`). Primero entra sin ventana con
  "Iniciar con Google"; si no alcanza, abre una ventana que se cierra al detectar la sesión. Las cookies de
  autenticación van al servicio de secretos (`linky-ripor`).
- `ripor login --paste`: pegar con entrada oculta el valor de la cabecera `cookie` de una petición a ripor.co, o la
  petición copiada como cURL. Sin terminal, por `LINKY_RIPOR_SESSION_INPUT`; en la web, **Conectores → Ripor**.
- En el servidor, **Conectores → Ripor → Conectar Ripor**: un botón de un solo uso que se pulsa en ripor.co
  ([cómo funciona](PUENTE-DE-GOOGLE.md#ripor)).
- `LINKY_RIPOR_COOKIE`: la cookie por entorno; tiene prioridad sobre la guardada.
- Ripor renueva los tokens con `Set-Cookie` cuando al de acceso (una hora) le quedan menos de 90 segundos; el de renovación
  sirve una vez. Con menos de 3 minutos las peticiones van de a una entre procesos (`ripor-session.lock`), lo nuevo se guarda
  antes de usarlo y una respuesta que borra las cookies no borra la sesión guardada. Si la sesión vence, el CLI la renueva sin
  ventana con la sesión de Google; si no puede, pide `ripor login`. En el servidor no se abre un navegador: se vuelve a conectar.
- `ripor session --renew` la usa una vez para mantenerla viva (`viva`, `vencida`, `sin_respuesta`, `sin_sesion`).
- `ripor session [--check]` muestra la sesión guardada (sin valores) y la valida; `ripor logout` la borra.

## Reglas

| Día | Jornada |
|-----|---------------|
| Lunes a jueves | 8,5 |
| Viernes | 8 |

- La fecha por defecto es el día en Colombia (`LINKY_TZ` la cambia). Fechas futuras bloqueadas.
- Fines de semana, festivos de Colombia (calculados sin red) y `extraHolidays` del perfil bloqueados: lo extra se
  acuerda aparte con el líder. En Azure van todas las horas trabajadas.
- El máximo es el de Ripor (8,5 h de lunes a jueves, 8 h el viernes), sumando todos los reportes del día. Menos horas se guardan: el preview dice cuánto falta y cuánto
  sustenta Azure (`avisos`), y la persona decide al aprobar. `--under-hours "<motivo>"` deja escrito por qué.
- Proyecto: el de siempre, el del reporte que se edita o el de `--project` (nombre, código, número o parte del nombre). Las
  opciones, con su dedicación, salen de la página de Ripor; `ripor status` y `ripor suggest` las muestran.
- Varios proyectos en un día: `--partes '[{"proyecto","horas","notas","evidencia"}, …]'`, un reporte por cada uno con una sola
  aprobación. Se guardan uno por uno; si uno falla, se para y se dice cuáles quedaron.
- Descripción de 50 a 500 caracteres (tope configurable con `descriptionMaxChars` del perfil de Ripor), sin fechas.
  Evidencia: una sola URL, obligatoria en Ripor. Si no se da, va la HU o Task de su Azure de ese día y `avisos` lo dice.

## Transporte

Valores del formulario (`agent/lib/ripor/http/index.ts`): `vehiculo_particular`, `moto_particular`,
`transporte_publico`, `bicicleta`, `patineta_electrica`, `caminata`, `carpooling` (Carro Compartido),
`apps_movilidad` y `trabajo_remoto`. `ripor catalog` agrega los que vea en reportes reales y no estén en la lista.

## Escritura segura

- El preview lleva `snapshotHash`; `ripor apply` exige `--approve --by --snapshot`, y borrar, además
  `--delete-confirmed`.
- Antes del POST, el journal (`ripor-journal.json`) registra la operación como `pending`. Un error de red durante el
  POST o una verificación que no cuadra la deja `unknown`, y cualquier entrada abierta bloquea nuevos envíos hasta
  `ripor reconcile`.
- Una sesión vencida antes de enviar es un fallo definitivo: no deja el journal abierto.
