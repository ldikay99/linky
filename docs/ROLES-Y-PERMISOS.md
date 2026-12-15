# Roles, permisos y aprobación de escrituras

Cada persona registra y ve su propio trabajo. Hay dos roles por cuenta: el de **plataforma** (qué administra en la
web) y el de **área** (qué hace en Azure y qué ve de su equipo). Los dos los asigna solo el administrador.

## Roles de plataforma

| Rol | En el código | Quién | Para qué |
|---|---|---|---|
| user | `member` | Cada persona del área | Registrar su propio día |
| admin | `admin` | Responsable de Linky en el área | Lo mismo, más gestionar cuentas y consultar la auditoría |
| dueña | `owner` | La persona de una instalación en su propio equipo (modo `single`) | Permisos de admin |

## Roles de área

Rigen en modo `multi` (servidor del área). En modo `single`, el CLI y el MCP la persona es su propia admin y rige su
perfil (`huCreation`), como siempre.

| Rol | En el código | Sus HU y Tasks | Las de su equipo | Crea HU | Cierra | Ve de su equipo |
|---|---|---|---|---|---|---|
| Usuario | `usuario` | Crea Tasks bajo HU existentes y las trabaja | No | No | No | Nada |
| Scrum | `scrum` | Sí | Crea, actualiza y cierra HU y Tasks | Sí | Sí | Horas del sprint por persona y día |
| Líder | `lider` | Sí | Actualiza y cierra | Sí | Sí | Horas del sprint por persona y día |

El asistente ayuda a todos por igual a analizar y redactar; lo que cambia es lo que puede escribir.

### Equipo de un scrum o líder

El admin define el equipo en **Personas**:

- **A cargo de**: a cada persona le asigna su scrum o líder (una cuenta activa con ese rol).
- **Etiqueta en Azure**: a cada scrum o líder, la etiqueta que su equipo pone en las Tasks (`System.Tags`, p. ej.
  `DAVIS DIAZ`).

Con eso:

- **En la web**, su equipo son las personas activas que el admin puso a su cargo. Es lo único que decide qué ve de
  otras personas; nadie se agrega solo a un equipo.
- **En Azure**, puede escribir en lo asignado a él, en lo que lleva su etiqueta («todos los que lo etiquetan están a
  su cargo») y en lo asignado al correo de una persona de su equipo.

## Qué ve y qué puede hacer cada rol

| Vista o acción | Usuario | Scrum | Líder | Admin |
|---|---|---|---|---|
| Su chat, memoria, adjuntos, conectores, recordatorios e informe de horas | Sí | Sí | Sí | Sí |
| Herramientas del chat | Las de su trabajo | Más `equipo_horas` | Más `equipo_horas` | Según su rol de área |
| Crear HU (`allow_hu_create` lo fija el servidor por rol) | No | Sí | Sí | Según su rol de área |
| Cerrar HU y Tasks (intent `cerrado`, `azure task --state cerrado`) | No | Las suyas y las de su equipo | Las suyas y las de su equipo | Según su rol de área |
| Actualizar, cambiar de estado o borrar en Azure | Lo asignado a él | Lo suyo y lo de su equipo | Lo suyo y lo de su equipo | Según su rol de área |
| Informe de horas de su equipo (`GET /api/team/reports/hours`, pestaña **Mi equipo**) | 403 | Sí | Sí | Según su rol de área |
| Personas, Plataforma, Incorporación, Registro diario, Auditoría, Secretos (`/api/admin/*`) | 403 | 403 | 403 | Sí, solo en `multi` |
| Informe de horas del área y su CSV | 403 | 403 | 403 | Sí |
| Asignar rol de plataforma, rol de área, persona a cargo y etiqueta | 403 | 403 | 403 | Sí (su propio rol de plataforma no) |
| Crear cuentas, desactivar, desbloquear, poner contraseña nueva | 403 | 403 | 403 | Sí, salvo la suya y la de la dueña (409) |
| Conversaciones, memoria, adjuntos, tokens o aprobaciones de otra persona | 404 | 404 | 404 | 404 |
| Aprobar o aplicar registros en nombre de otra persona | No | No | No | No |
| Iniciar sesión en Google, Ripor o Google Chat con ventana | Modo `single` con `LINKY_WEB_INTERACTIVE_LOGIN=1`; si no, 409 | | | |

Un id ajeno en la dirección o en la API responde como si no existiera (404) y una ruta que el rol no tiene responde 403
y queda en la auditoría. Lo prueban `web/tests/access.test.ts` (todas las rutas, ids ajenos, admin y member),
`web/tests/roles.test.ts` (rol de área, equipo, herramientas) y `tests/area-scope.test.ts` (alcance en Azure).

## Cómo lo hace cumplir el servidor

| Capa | Qué revisa |
|---|---|
| Rutas (`security/auth.ts`, `reports.ts`) | Sesión, CSRF, rol de plataforma (`config.role`) y rol de área en la ruta del equipo |
| Herramientas (`linky/tools.ts`) | `buildToolSet` da a cada rol solo sus herramientas y su esquema; `runTool` y `runApproved` lo revisan otra vez antes de escribir |
| CLI (`agent/lib/azure/scope.ts`) | La web le pasa el rol en `LINKY_ACCESS` en cada llamada (el modelo no puede tocarla). Antes de crear o cambiar un work item, el cliente de Azure lee el item y el usuario del PAT y bloquea lo que está fuera del alcance; el borrado lo revisa al mostrar y al enviar a la papelera |
| Perfil (`/api/onboarding/profile`) | `huCreation` sale del rol; la persona no lo elige |

Sin `LINKY_ACCESS` (CLI y MCP locales, modo `single`) no hay alcance de rol: limitan el PAT y el perfil, y Linky no
cierra work items. Un `LINKY_ACCESS` ilegible cuenta como `usuario`.

## Cuentas y sesiones

- Las crea el admin en **Personas** con nombre, correo (usuario), contraseña inicial, rol de plataforma, rol de área,
  persona a cargo y etiqueta. Sin enlaces de invitación ni enlaces mágicos.
- Con la contraseña inicial (o la que pone el admin si la olvidó) solo puede ver su sesión, cambiarla o salir: el resto
  responde 403 `password-change` hasta que la cambie por una suya, distinta de la inicial.
- La persona cambia su contraseña cuando quiera; eso cierra sus otras sesiones.
- Cada inicio de sesión crea una sesión nueva y propia (cookie `HttpOnly`, `Secure`, `SameSite=Strict`).

Quien opera el servidor crea la primera cuenta admin con `web:cuentas` (contraseña inicial al azar, mostrada una vez);
contraseñas, bloqueo y sesiones en [web/README.md](../web/README.md#cuentas-y-acceso-modo-multi).

Los informes de equipo y del área los arma el servidor corriendo `report hours` con el espacio y las credenciales de
cada persona: llegan horas por día y totales, nunca una credencial, y cada consulta queda en la auditoría. El contenido
y los secretos de cada persona están cifrados con claves por persona ([DATOS-SENSIBLES.md](DATOS-SENSIBLES.md#claves)).

## Política de aprobación de escrituras

Aplica a toda escritura en Azure DevOps, Ripor y Google Chat, desde el CLI, el MCP o la web:

1. **Vista previa.** Linky arma la propuesta completa (campos, horas, evidencias) y calcula una huella de su contenido
   (`snapshotHash`).
2. **Revisión.** La persona ve exactamente lo que se va a escribir.
3. **Permiso.** Solo la persona dueña del registro lo da: con su "sí" en el CLI y el MCP o, en la web, según el
   [modo de permiso](#modos-de-permiso-web) que eligió: la tarjeta **Permitir / No permitir** atada a la vista previa que
   muestra, o la aplicación directa de lo que su modo no pregunta. Por MCP, la herramienta de aplicar exige
   `approved: true` y el `snapshot`.
4. **Aplicación.** El CLI escribe solo si la huella aprobada coincide con la vista previa vigente y el item sigue en el
   alcance de su rol; si algo cambió, se rechaza y se vuelve a proponer. En la web, la vista previa de Ripor aplicada
   (o incierta) se consume: aprobar dos veces la misma tarjeta no escribe dos veces.
5. **Conciliación.** Si el resultado queda incierto, se revisa el destino antes de repetir. Nunca se reintenta a
   ciegas.
6. **Auditoría.** En la web queda registrado cada permiso dado, negado, reemplazado o aplicado sin preguntar (con el
   modo), y cada cambio de modo, con la persona y la herramienta, sin contenido ni secretos.

### Modos de permiso (web)

Cada persona elige el suyo en el cuadro de escribir (`PATCH /api/me/permissions`); rige desde la siguiente escritura.
Lo decide el servidor con la vista previa (`web/server/linky/permissions.ts`): el asistente no puede cambiarlo.

| Escritura | Normal (por defecto) | Acceso total |
|---|---|---|
| Borrar en Azure o en Ripor | Pide permiso | Pide permiso |
| Crear una Task, pasarla a planeación o En Curso, cambiar su título, descripción, etiquetas, fechas o estimado | Aplica | Aplica |
| Poner la entrega planeada que falta en el sprint | Aplica | Aplica |
| Entregar o pasar a cualquier otro estado, registrar horas, asignar a otra persona | Pide permiso | Aplica |
| Vista previa con un aviso de regla del área, con bloqueos o que no se pudo revisar | Pide permiso | Aplica; con bloqueos el CLI no la deja pasar |
| Plan del día (varios items), horas del día, Ripor, Google Chat | Pide permiso | Aplica |

El modo no amplía lo que el rol permite: el rol y el CLI se revisan igual antes de escribir. En los dos modos hay vista
previa y la tarjeta queda en el chat con lo que se escribió.

Mientras un permiso está pendiente la conversación sigue: el asistente atiende lo demás, se lo recuerda a la persona y la
interfaz lo deja a la vista. Otra vista previa de la misma escritura reemplaza el permiso anterior, que ya no se puede
aplicar; cada Task conserva la suya, así que varias pueden esperar a la vez.

La papelera de Azure sigue el mismo flujo: `azure delete --id` muestra el work item y su huella (organización, id y
revisión), y `--approve --snapshot <hash>` lo envía a la papelera (recuperable desde Azure) solo si sigue igual. En la
web, `azure_delete_confirm` exige el `snapshot` y el id del último preview de `azure_delete` en la conversación; si no
coinciden, se cancela sin ejecutar nada.

Cerrar work items lo hacen solo scrum y líder (lo suyo y lo de su equipo). Para los demás, y sin rol de área, un intent
`cerrado` se rechaza en el preview (CLI, MCP y web) con el comando para pedir `entregado`, y el apply bloquea cualquier
cambio a un estado de cierre. Removido nunca se aplica como estado: eso es la papelera.
