# Roles, permisos y aprobación de escrituras

Cada cuenta tiene un solo rol, que asigna el admin. Cada rol puede lo del anterior y algo más.

| Rol | En el código | Quién | Qué ve | Qué hace en Azure |
|---|---|---|---|---|
| Usuario | `usuario` | Cada persona del área | Solo lo suyo | Crea Tasks bajo HU existentes y trabaja lo asignado a él |
| Líder | `lider` | Quien tiene un equipo | Lo suyo, las horas de su equipo y quién lo etiqueta | Lo suyo y lo de su equipo: crea HU y Tasks (también para ellos), las actualiza y las cierra |
| Admin | `admin` | Responsable de Linky en el área | Lo de todas las personas, las cuentas y la auditoría | Lo mismo que un líder, con lo de todas las personas |
| Owner | `owner` | Quien instaló Linky en su propio equipo (modo `single`) | Lo mismo que admin | Lo mismo que admin; si crea las HU lo elige en su perfil |

Owner no se asigna: es la única cuenta de una instalación `single`. El asistente ayuda a todos por igual a analizar y
redactar; lo que cambia es lo que puede ver y escribir.

### Equipo de un líder

El admin lo define en **Personas**:

- **A cargo de**: a cada persona le asigna su líder (una cuenta activa con rol líder o admin).
- **Etiqueta en Azure**: a cada líder, la etiqueta que su equipo pone en las HU y Tasks (`System.Tags`, p. ej.
  `DAVIS DIAZ`).

Con eso:

- **En la web**, su equipo son las personas activas que el admin puso a su cargo. Es lo único que decide qué ve de
  otras personas; nadie se agrega solo a un equipo.
- **En Azure**, puede escribir en lo asignado a él, en lo que lleva su etiqueta («todos los que lo etiquetan están a
  su cargo») y en lo asignado al correo de una persona de su equipo. Lo que crea va para él, para alguien a su cargo o
  con su etiqueta.

El equipo de un admin son todas las personas activas, sin ponérselas a cargo. Al pasar un líder a usuario, su equipo queda
sin líder y él sin etiqueta.

## Qué ve y qué puede hacer cada rol

| Vista o acción | Usuario | Líder | Admin |
|---|---|---|---|
| Su chat, memoria, adjuntos, conectores, recordatorios e informe de horas | Sí | Sí | Sí |
| Horas del equipo (`GET /api/team/reports/hours`, herramienta `equipo_horas`) | 403 | Su equipo | Todas las personas |
| Quién etiqueta en Azure (`GET /api/team/tags`, herramienta `azure_team`) | 403 | Su etiqueta | La de todos los líderes |
| Crear HU (`allow_hu_create` lo fija el servidor por rol) | No | Para él o su equipo | Para cualquiera |
| Buscar, ver el tablero y el detalle en Azure (`azure_find`, `azure_board`, `azure_item`) | Lo asignado a él y las HU donde tiene Tasks | Lo suyo y lo de su equipo | Todo |
| PR y commits (`azure_code`) | Los suyos | Los suyos y los de las personas a su cargo | Los de todos |
| Clonar una HU, con o sin sus Tasks | No | Las suyas y las de su equipo | Todas |
| Crear, cambiar o borrar (vacío) un sprint | No | Sí | Sí |
| Mover de sprint o de HU, y lo pendiente de un sprint a otro | Lo asignado a él | Lo suyo y lo de su equipo | Todo |
| Asignar a otra persona | No | A su equipo | A cualquiera |
| Pedirle algo a su líder (`/api/requests`, herramienta `lider_pedir`) | A su líder o, sin líder, a un admin | A su líder o a un admin | No aplica |
| Cerrar HU y Tasks (intent `cerrado`, `azure task --state cerrado`) | No | Las suyas y las de su equipo | Las de todos |
| Actualizar, cambiar de estado o borrar en Azure | Lo asignado a él | Lo suyo y lo de su equipo | Lo de todos |
| Personas, Plataforma, Incorporación, Registro diario, Auditoría, Secretos (`/api/admin/*`) | 403 | 403 | Sí, solo en `multi` |
| Informe de horas del área y su CSV | 403 | 403 | Sí |
| Asignar rol, persona a cargo y etiqueta | 403 | 403 | Sí (su propio rol no) |
| Crear cuentas, desactivar, desbloquear, poner contraseña nueva | 403 | 403 | Sí, salvo la suya y la de owner (409) |
| Conversaciones, memoria, adjuntos, tokens o aprobaciones de otra persona | 404 | 404 | 404 |
| Aprobar o aplicar registros en nombre de otra persona | No | No | No |
| Iniciar sesión en Google, Ripor o Google Chat con ventana | Modo `single` con `LINKY_WEB_INTERACTIVE_LOGIN=1`; si no, 409 | | |

El rol no amplía lo que permite Azure: cada quien escribe con su propio token, así que un líder necesita permiso en el
proyecto de su equipo.

Un id ajeno en la dirección o en la API responde como si no existiera (404) y una ruta que el rol no tiene responde 403
y queda en la auditoría. Lo prueban `web/tests/access.test.ts` (todas las rutas, ids ajenos, admin y usuario),
`web/tests/roles.test.ts` (rol, equipo, herramientas) y `tests/area-scope.test.ts` (alcance en Azure).

## Solicitudes al líder

Lo que el rol de una persona no hace (crear una HU, cerrar una actividad, reasignar, un sprint) se lo pide a su líder desde
**Azure → Pedir a…** o en el chat. El líder la ve en **Azure → Solicitudes**, la hace con su propia credencial y la marca
como hecha, o la rechaza con un motivo; quien la envió ve el estado y la respuesta, y puede retirarla mientras está
pendiente. Solo la ven esas dos personas; el texto va cifrado. Existen en modo `multi`.

## Cómo lo hace cumplir el servidor

| Capa | Qué revisa |
|---|---|
| Rutas (`security/auth.ts`, `reports.ts`) | Sesión, CSRF y rol: `config.role` en las de admin, y líder o admin en las de equipo |
| Herramientas (`linky/tools.ts`) | `buildToolSet` da a cada rol solo sus herramientas y su esquema; `runTool` y `runApproved` lo revisan otra vez antes de escribir |
| CLI (`agent/lib/azure/scope.ts`) | La web le pasa el rol en `LINKY_ACCESS` en cada llamada (el modelo no puede tocarla). Antes de crear o cambiar un work item, el cliente de Azure lee el item y el usuario del PAT y bloquea lo que está fuera del alcance; el borrado lo revisa al mostrar y al enviar a la papelera |
| Perfil (`/api/onboarding/profile`) | `huCreation` sale del rol; solo owner lo elige |

Sin `LINKY_ACCESS` (CLI y MCP locales) no hay alcance de rol: limitan el PAT y el perfil, y Linky no
cierra work items. Un `LINKY_ACCESS` ilegible cuenta como `usuario`.

## Cuentas y sesiones

- Las crea el admin en **Personas** con nombre, correo (usuario), contraseña inicial, rol, persona a cargo y
  etiqueta. Sin enlaces de invitación ni enlaces mágicos.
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
| Con `azure_manage`: un solo item con cambios de rutina, moverlo de sprint o crear una Task propia | Aplica | Aplica |
| Con `azure_manage`: varios cambios, una HU nueva o clonada, sprints, cierres, asignar a otra persona | Pide permiso | Aplica |
| Borrar un sprint (solo vacío) | Pide permiso | Pide permiso |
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

Cerrar work items lo hacen líder (lo suyo y lo de su equipo), admin y owner. Para un usuario, y en el CLI y el MCP locales, un intent
`cerrado` se rechaza en el preview (CLI, MCP y web) con el comando para pedir `entregado`, y el apply bloquea cualquier
cambio a un estado de cierre. Removido nunca se aplica como estado: eso es la papelera.
