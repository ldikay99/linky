# Roles, permisos y aprobación de escrituras

Linky trabaja con dos roles. Cada persona tiene uno, y el rol solo amplía lo que se puede administrar: nadie registra
ni lee el trabajo de otra persona en su nombre. Los roles de otras áreas se definen cuando Linky se abra a ellas.

## Roles

| Rol | Quién | Para qué |
|---|---|---|
| user | Cada persona del área de Datos | Registrar su propio día. |
| admin | Responsable de Linky en el área | Lo mismo que user, más gestionar las cuentas y la operación del servidor. |

En el código, user es `member`. La dueña de una instalación en su propio equipo (modo `single`, rol `owner`) tiene los
permisos de admin. El servidor valida el rol en cada ruta: una ruta de admin responde 403 a un `member`. Las reglas de
qué ve cada rol están en `web/shared/roles.ts`, y las usan igual el servidor y la interfaz: la interfaz solo muestra lo
que el servidor permite.

| Vista o acción de la web | Quién la ve | Si se pide igual |
|---|---|---|
| Personas (cuentas, auditoría, accesos a secretos) | admin y dueña, solo en modo `multi` | 403 a un `member` |
| Repositorios (buscar, quitar, listar) | modo `single` | 409: en el servidor del área serían carpetas del servidor |
| Iniciar sesión en Google, Ripor o Google Chat | modo `single` con pantalla (`LINKY_WEB_INTERACTIVE_LOGIN=1`) | 409: en `multi` la ventana se abriría en el servidor |
| Cambiar contraseña y cerrar sesión | modo `multi` | Cambiar contraseña: 409 en `single` (se entra directo) |

## Permisos

| Acción | user | admin |
|---|---|---|
| Conversar con el asistente y adjuntar evidencias | Sí | Sí |
| Conectar sus propias cuentas (Azure DevOps, Google, Ripor) | Sí | Sí |
| Registrar repositorios para evidencia de desarrollo | Solo en su equipo (modo `single`) | Solo en su equipo (modo `single`) |
| Ver y aprobar las vistas previas de sus registros | Sí | Sí |
| Ver sus conversaciones, memoria y adjuntos | Sí | Sí |
| Crear, desactivar y desbloquear cuentas, y asignar roles | No | Sí |
| Consultar el registro de auditoría y de accesos a secretos | No | Sí |
| Ver conversaciones, memoria, adjuntos o tokens de otra persona | No | No |
| Aprobar o aplicar registros en nombre de otra persona | No | No |

El admin opera la plataforma, pero los secretos y el contenido de cada persona están cifrados con claves por persona y
tampoco puede leerlos.

## Política de aprobación de escrituras

Aplica a toda escritura en Azure DevOps, Ripor y Google Chat:

1. **Vista previa.** Linky arma la propuesta completa (campos, horas, evidencias) y calcula una huella de su contenido.
2. **Revisión.** La persona ve exactamente lo que se va a escribir.
3. **Aprobación.** Solo la persona dueña del registro aprueba, con un botón en la web o con su "sí" en el chat.
4. **Aplicación.** Se escribe solo si la huella aprobada coincide con la vista previa vigente; si algo cambió, se
   rechaza y se vuelve a proponer.
5. **Conciliación.** Si el resultado de una escritura queda incierto, se revisa el destino antes de repetirla. Nunca se
   reintenta a ciegas, y mientras haya una sin conciliar "Borrar mis datos" no borra nada.
6. **Auditoría.** En la web, cada aprobación o rechazo queda registrado con la persona y la herramienta, sin
   contenido ni secretos.

## Sesiones y cuentas

- Contraseña guardada como hash argon2id; nunca en texto plano. Nadie tiene contraseña por defecto: la persona fija
  la suya con un enlace de un solo uso que le entrega el admin.
- Bloqueo progresivo tras intentos fallidos, por cuenta y por IP; vence solo o lo quita el admin.
- La sesión se cierra tras 12 h sin uso y a los 7 días; la persona puede cerrar la actual o todas.
- Las cuentas se crean y desactivan por el administrador; una cuenta desactivada no puede iniciar sesión ni conserva
  sesiones abiertas.
- Reglas y parámetros en `web/README.md` (Cuentas y acceso).
