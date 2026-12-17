# Contribuir a Linky

Linky crece con quienes lo usan. Un bug corregido o una ampliación (un comando, una regla de un área) que quede
probada se propone con un PR. El mantenedor (**Jonathan Contreras**, @ldikay99) revisa y aprueba todo antes de
integrarlo a `main`.

`main` está protegido: nadie más que el mantenedor sube cambios a `main`, ni directo ni integrando un PR, y no se
puede borrar ni reescribir su historial. Quien colabora crea su rama, abre el PR y espera la aprobación; lo pendiente
está en [docs/PLAN.md](docs/PLAN.md).

## Pruebas

| Comando | Qué prueba |
|---|---|
| `npm run typecheck` | Tipos del núcleo (`agent/`, `scripts/`, `tests/`) |
| `npm test` | Núcleo, CLI y MCP con servicios simulados (sin cuentas reales), incluido el contrato CLI ↔ MCP ↔ docs |
| `npm run web:test` | Web: autenticación, almacenamiento, adjuntos, memoria, aprobaciones, seguridad y punta a punta (SQLite) |
| `npm run test:regresion` | Solo la suite de regresión de punta a punta (núcleo por CLI y MCP, y web) con un resumen por escenario; ya corre dentro de `npm test` y `npm run web:test` |
| `npm run web:test:pg` | Las mismas pruebas de la web contra PostgreSQL en Docker (lo levanta y, si no estaba corriendo, lo detiene) |
| `npm --prefix web run typecheck` | Tipos de la web |
| `npm run scan` | Busca secretos en el árbol (lo corre el pre-commit) |
| `npm run security` | Toda la verificación de seguridad (ver abajo); con `-- --pg`, también contra PostgreSQL |
| `npm run demo:mock` / `npm run demo:ripor` | Flujo completo de Azure (con `LINKY_AZURE_MODE=mock`) y de Ripor, sin red |

`npm run web:test` necesita las dependencias de la web (`npm run web:install`). Cada corrida usa su propia carpeta
temporal y la borra al terminar; dentro de una prueba, las carpetas se crean con `tempDir()` de
`tests/support/tempDir.ts`.

### Seguridad

`npm run security` falla si algo de esto falla:

- **Dependencias**: `npm audit` de la raíz y de la web en 0 vulnerabilidades.
- **Secretos en el repo**: `npm run scan`.
- **Accesos por rol** (`web/tests/access.test.ts`): cada ruta registrada de la API contra sin sesión (401), persona y
  admin; Origin y CSRF de la propia sesión en toda escritura; solo `/api/admin/*` es de admin, y entero. Una persona
  no ve ni toca datos, chats, aprobaciones, archivos, memoria ni secretos de otra, tampoco el admin.
- **Cifrado**: bóveda y almacén de secretos (`tests/vault-store`, `secrets`, `secret-audit`), base y adjuntos
  cifrados en reposo (`web/tests/store`, `files`), contraseñas argon2id (`password`), logs sin cookies, CSRF,
  contraseñas ni enlaces (`access`).
- **Sesiones**: cookie HttpOnly, Secure, SameSite=Strict; vencimiento absoluto y por inactividad, cierre, rotación,
  fijación y CSRF ligado a la sesión (`access`, `auth`).
- **Límites de uso**: bloqueo por intentos de inicio de sesión, tope de peticiones por persona e IP, tamaño de subidas
  y de cuerpos (`auth`, `access`, `files`).

### Punta a punta

`web/tests/day-e2e.test.ts` registra un día completo desde el chat: la persona pide registrar su día, el asistente
consulta el día, propone horas por Task, la persona aprueba, se escribe en Azure; luego el preview de Ripor, su
aprobación y la escritura. Verifica que cada escritura llega una sola vez con los datos correctos, que sin aprobación,
con un rechazo o cancelando no se escribe nada, que cerrar la pestaña no corta una escritura aprobada y que los
totales cumplen la jornada (lunes a jueves 8,5 h, viernes 8 h). `web/tests/ui-e2e.test.ts` hace lo mismo desde la
interfaz compilada en Chrome o Edge sin ventana (sin ninguno de los dos, se salta); con
`LINKY_E2E_SCREENSHOTS=<carpeta>` guarda una captura de cada paso y `LINKY_E2E_BROWSER=<programa>` usa otra versión de Chrome en las pruebas del visor. Con `LINKY_E2E_ARTIFACTS=<carpeta>`, cada prueba de interfaz que falla deja ahí su rastro (pasos con la página en cada uno, consola y red; se abre con `npx playwright show-trace`) y una captura de cada pestaña como quedó; en GitHub queda como artefacto de la corrida. `LINKY_E2E_REACT=desarrollo` las corre con React de desarrollo, que monta cada efecto dos veces y saca a la luz lo que no se limpia; `LINKY_E2E_DIST=<carpeta>` usa una interfaz ya compilada. `web/tests/hours-e2e.test.ts` y `hours-ui.test.ts`
hacen lo mismo con el informe de horas del sprint (API y Chrome o Edge): horas por día contra el festivo, el viernes y
los descuadres, el área del admin y su CSV.

El modelo es simulado y determinista; Azure DevOps y Ripor son servidores HTTP simulados (`web/tests/e2e/fakes.ts`).
El CLI llega a ellos con `web/tests/e2e/net-guard.mjs`, que bloquea cualquier otro destino y el navegador de Linky:
nunca se toca Azure, Ripor ni Google reales.

### Regresión de punta a punta

`npm run test:regresion` corre solo esta suite y termina con una línea por escenario (ok o falla) y un resumen. Está en
`tests/regresion/` (núcleo: procesos reales del CLI y del servidor MCP, cada archivo con su persona, su bóveda y su
carpeta temporal, que se borra al terminar) y en `web/tests/regresion.test.ts` (desde el chat y la API). Azure DevOps y
Ripor son los simulados de `web/tests/e2e/fakes.ts`, que también cortan la conexión a mitad de una escritura (`fault`).
No usa red ni PAT.

| Archivo | Escenarios |
|---|---|
| `dia-completo` | Un miércoles: `day` → horas de Azure → hash aprobado → Ripor → `report hours` cuadrado (8,5 h); reaplicar no duplica; un hash viejo se rechaza |
| `paridad-mcp` | Un viernes (8 h) por MCP; las lecturas y los previews son idénticos a los del CLI; sin `approved` o con otro hash no escribe |
| `incierto-antes`, `incierto-despues` | Conexión cortada antes o después de que el sistema escribiera: no se reintenta a ciegas, se concilia (`reconcile --key`, `ripor reconcile`) y nada queda duplicado |
| `reglas-jornada` | Festivo de Colombia y fin de semana no se exigen; las horas van al día en que se trabajó (`workDayOf`) |
| `reglas-contenido` | Descripción o título con fecha se bloquea; solo cuentan las reuniones confirmadas |

Al agregar un escenario, usa `crearMundo()` de `tests/regresion/mundo.ts`; sus pruebas llaman a `w.cli(...)` o
`w.mcp()` y revisan lo que llegó a cada servidor simulado.

El CI (`.github/workflows/ci.yml`) corre en Windows y Linux: typecheck, pruebas, `scan`, los dos demos y
`npm audit` del núcleo; typecheck, pruebas, build y `npm audit` de la web; las pruebas de la web contra PostgreSQL y
el build de la imagen Docker.

## Reglas

- **Cero secretos**: nada de PATs, cookies, tokens, `.linky/`, perfiles de navegador ni datos reales de personas,
  organizaciones o reportes. El pre-commit (`npm run scan`) y el CI lo bloquean.
- **Datos sintéticos** en pruebas y ejemplos (`example.com`, `ExampleOrg`, nombres genéricos).
- **Fail-closed**: ante una respuesta incierta de Azure, Ripor o Google, detenerse y reconciliar; nunca reintentar a
  ciegas.
- **Aprobación de la persona** antes de cualquier escritura (preview + hash). Sin atajos que la salten.
- **Comando nuevo del CLI**: registrarlo en `agent/lib/cli/commands.ts` y darle herramienta MCP en
  `agent/lib/mcp/tools.ts`, o una razón en `CLI_ONLY` (solo inicio de sesión o configuración). Su salida sigue el
  contrato de `agent/lib/cli/output.ts`. `tests/cli-contract.test.ts` lo verifica, junto con que README, AGENTS,
  CONTRIBUTING, `docs/` y las skills solo citen comandos y herramientas que existen.
- **Cambios en `agent/`**: mantener funcionando el CLI, el MCP y la web; correr también `npm run web:test`.
- **Esquema de la web**: una migración nueva por cambio, con el mismo número en `web/server/store/migrations/sqlite/`
  y `postgres/`; una migración aplicada no se edita.
- **Cambios de comportamiento**: actualizar la skill (`skills/`) y la documentación que lo describe.
- Windows, macOS y Linux: rutas con `path`, sin dependencias nativas nuevas sin necesidad.
- Commits y PRs sin líneas de coautoría ni créditos de herramientas de IA.

## Proponer el cambio

```bash
npm run contribute -- --topic "<tema corto>" --title "<título del PR>" --summary "<qué cambia y por qué>"
```

1. Corre `typecheck`, `test` y `scan`; si algo falla, no sube nada. No corre `web:test`.
2. Crea la rama `contrib/<usuario-github>/<tema>`, o la reutiliza si ya está en ella.
3. Hace commit con la identidad de git de la persona y sube la rama al repo o, sin permiso de escritura, a su fork.
4. Abre el PR contra `main`, o lo actualiza si ya existe. Nunca integra.

Requiere [GitHub CLI](https://cli.github.com/) con sesión (`gh auth login`). `--dry-run` muestra los pasos sin
ejecutarlos. Plantilla del PR: `.github/pull_request_template.md`.

## Si eres una IA

Cuando la persona pida un ajuste que sirve a todos (no algo de su configuración):

1. Haz el cambio mínimo y añade o actualiza las pruebas.
2. Pruébalo con sus cuentas si aplica, sin dejar datos suyos en el repo.
3. Muéstrale el resumen y, con su aprobación, ejecuta `npm run contribute`.
4. Si pide más ajustes sobre lo mismo, sigue en su rama y vuelve a ejecutar `npm run contribute` (actualiza el PR).

La configuración personal (plantilla de chat, proyecto de área, organizaciones) no va al repo: vive en su `~/.linky`.
