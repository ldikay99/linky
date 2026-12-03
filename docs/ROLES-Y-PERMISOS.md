# Roles, permisos y aprobación de escrituras

Cada persona registra y ve solo su propio trabajo. El rol amplía lo que se puede administrar en la web, nunca el acceso
al trabajo de otra persona.

## Roles

| Rol | En el código | Quién | Para qué |
|---|---|---|---|
| user | `member` | Cada persona del área | Registrar su propio día |
| admin | `admin` | Responsable de Linky en el área | Lo mismo, más gestionar cuentas y consultar la auditoría |
| dueña | `owner` | La persona de una instalación en su propio equipo (modo `single`) | Permisos de admin |

El servidor valida el rol en cada ruta: una ruta de admin responde 403 a un `member` y queda en la auditoría. Las
reglas de qué ve cada rol están en `web/shared/roles.ts` y las usan el servidor y la interfaz.

| Vista o acción de la web | Disponible | Si se pide sin estarlo |
|---|---|---|
| Personas (cuentas, auditoría, accesos a secretos) | admin y dueña; la interfaz la muestra solo en modo `multi` | 403 a un `member` |
| Plataforma (salud, respaldos, prueba de restauración, alertas) | admin y dueña, en la misma hoja Personas | 403 a un `member` |
| Informe de horas propio (Azure contra Ripor por día del sprint) | Toda persona con sesión | |
| Informe de horas del área y su CSV | admin y dueña | 403 a un `member` |
| Repositorios (buscar, quitar) | Modo `single` | 409: en el servidor serían carpetas del servidor |
| Iniciar sesión en Google, Ripor o Google Chat | Modo `single` con `LINKY_WEB_INTERACTIVE_LOGIN=1` | 409: sin pantalla, o en `multi`, donde la ventana se abriría en el servidor |
| Conectar Ripor (sesión pegada) y Calendar (dirección iCal) | Siempre | |
| Iniciar sesión, aceptar invitación, cambiar contraseña | Modo `multi` | 409 en `single` (se entra directo) |

## Permisos

| Acción | user | admin |
|---|---|---|
| Conversar con el asistente y adjuntar evidencias | Sí | Sí |
| Conectar sus cuentas | Azure con PAT, Ripor con la sesión pegada y Calendar con la dirección iCal; Gmail y Chat solo en modo `single` con pantalla | Igual |
| Registrar repositorios para evidencia de desarrollo | Solo en modo `single` | Solo en modo `single` |
| Ver y aprobar las vistas previas de sus registros | Sí | Sí |
| Ver y borrar sus conversaciones, memoria y adjuntos | Sí | Sí |
| Crear, desactivar y desbloquear cuentas, asignar roles, generar enlaces | No | Sí, salvo su propia cuenta y la de la dueña (409) |
| Ver sus recordatorios del registro diario, activarlos o apagarlos y elegir su hora | Sí | Sí |
| Ver quién tiene días por registrar (solo conteo y fechas, nunca el contenido de sus registros) | No | Sí |
| Consultar la auditoría y los accesos a secretos | No | Sí |
| Ver las horas por día de otras personas (informe del área) | No | Sí: solo horas, sin Tasks, conversaciones ni credenciales |
| Ver conversaciones, memoria, adjuntos o tokens de otra persona | No | No |
| Aprobar o aplicar registros en nombre de otra persona | No | No |

El informe del área lo arma el servidor corriendo `report hours` con el espacio y las credenciales de cada persona activa:
el admin recibe horas por día y totales, nunca una credencial. Cada consulta o exportación queda en la auditoría.

La web no tiene ruta para leer el contenido ni los secretos de otra persona. Están cifrados con claves por persona
derivadas de la clave maestra, que custodia quien opera el servidor ([DATOS-SENSIBLES.md](DATOS-SENSIBLES.md#claves)).

Quien opera el servidor crea la primera cuenta admin y resuelve accesos con `web:cuentas`; contraseñas, bloqueo y
sesiones en [web/README.md](../web/README.md#cuentas-y-acceso-modo-multi).

## Política de aprobación de escrituras

Aplica a toda escritura en Azure DevOps, Ripor y Google Chat, desde el CLI, el MCP o la web:

1. **Vista previa.** Linky arma la propuesta completa (campos, horas, evidencias) y calcula una huella de su contenido
   (`snapshotHash`).
2. **Revisión.** La persona ve exactamente lo que se va a escribir.
3. **Aprobación.** Solo la persona dueña del registro aprueba: con su "sí" en el chat o, en la web, con la tarjeta
   **Aprobar / Cancelar** atada a la vista previa que muestra. Por MCP, la herramienta de aplicar exige
   `approved: true` y el `snapshot`.
4. **Aplicación.** El CLI escribe solo si la huella aprobada coincide con la vista previa vigente; si algo cambió, se
   rechaza y se vuelve a proponer. En la web, la vista previa de Ripor aplicada (o incierta) se consume: aprobar dos
   veces la misma tarjeta no escribe dos veces.
5. **Conciliación.** Si el resultado queda incierto, se revisa el destino antes de repetir. Nunca se reintenta a
   ciegas.
6. **Auditoría.** En la web, cada aprobación o rechazo queda registrado con la persona y la herramienta, sin contenido
   ni secretos.

La papelera de Azure sigue el mismo flujo: `azure delete --id` muestra el work item y su huella (organización, id y
revisión), y `--approve --snapshot <hash>` lo envía a la papelera (recuperable desde Azure) solo si sigue igual. En la
web, `azure_delete_confirm` exige el `snapshot` y el id del último preview de `azure_delete` en la conversación; si no
coinciden, se cancela sin ejecutar nada.

Linky no cierra work items: el cierre lo hace el líder del equipo. Un intent `cerrado` se rechaza en el preview (CLI,
MCP y web) con el comando para pedir `entregado`, y el apply bloquea cualquier cambio a un estado de cierre.
