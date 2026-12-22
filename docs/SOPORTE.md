# Procedimiento de soporte

Cómo pedir ayuda con Linky y cómo se atiende. Para el uso normal: [manual de uso](MANUAL-DE-USO.md); para quien opera
el servidor: [guía de administración](GUIA-DE-ADMINISTRACION.md).

## Contenido

1. [Niveles de atención](#niveles-de-atención)
2. [Cómo reportar](#cómo-reportar)
3. [Diagnóstico](#diagnóstico)
4. [Problemas comunes y su arreglo](#problemas-comunes-y-su-arreglo)
5. [Escalamiento](#escalamiento)
6. [Tiempos](#tiempos)

## Niveles de atención

| Nivel | Quién | Qué resuelve |
|---|---|---|
| 1. La persona | Quien usa Linky | Lo que dice `doctor` o `alerts`, con el arreglo exacto que muestran |
| 2. Responsable de Linky del área | Rol `admin` con acceso al servidor | Cuentas, contraseñas, bloqueos, servicios caídos, actualizaciones, respaldos |
| 3. Mantenimiento de Linky | Autor y mantenedores del repositorio | Errores del producto y mejoras |

## Cómo reportar

Antes de reportar, la persona ejecuta el diagnóstico (siguiente sección). Un buen reporte lleva:

1. **Qué intentabas** (por ejemplo, «registrar las horas del 2026-11-25 en Azure»).
2. **Qué pasó**: el mensaje exacto que viste, o una captura de pantalla.
3. **Dónde**: web del área, o CLI/MCP en tu equipo.
4. **El resultado de `doctor`** y, si aplica, de `alerts` (sin editar; no contienen secretos).
5. **Desde cuándo** falla y si antes funcionaba.

Nunca incluyas en el reporte tokens (PAT), contraseñas ni cookies. Si se te escapó uno, avisa
al admin: se reemplaza (PAT nuevo, contraseña nueva).

Se reporta al responsable de Linky del área. Los errores del producto los abre el admin como incidencia en el
repositorio (`https://github.com/ldikay99/linky`). El repositorio es público: la incidencia lleva solo el mensaje de
error y los pasos, sin nombres, correos, organizaciones, proyectos ni la salida completa de `doctor`.

## Diagnóstico

```bash
npm run linky -- doctor    # estado de cada conexión y el comando que arregla cada problema
npm run linky -- alerts    # Ripor pendiente, PAT por vencer, Tasks estancadas, eventos sin clasificar, navegadores huérfanos
```

En la web: escribe «estado» en el chat, o abre **Conectores** (pulsa el botón de volver a revisar).

`doctor` revisa estas áreas; las de `chat` y `linky` son informativas y no lo hacen fallar:

| Área | Qué comprueba |
|---|---|
| `node` | Versión de Node.js |
| `navegador` | `playwright-core` instalado (solo para logins y Google) |
| `llavero` | Dónde se guardan los secretos |
| `azure …` | Cada organización conectada: el token funciona |
| `azure perfil` | Lo que Linky dedujo de la persona (proyecto) y el vencimiento del token |
| `ripor setup`, `ripor sesión`, `ripor journal` | Proyecto de área, sesión (comprobada contra Ripor) y operaciones pendientes de conciliar |
| `procesos` | Navegadores de Linky huérfanos |
| `google puente` | El puente de Google sigue reportando y Google dio todos los permisos |
| `google cuenta` | Cuenta conectada con «Continuar con Google» |
| `google calendar` | La dirección iCal sigue entregando el calendario |
| `google` | Sesión de Google del navegador de Linky (Calendar, Gmail, Chat, Ripor con Google) |
| `chat` | Chat de reporte (opcional) |
| `dev` | Los repositorios vinculados siguen a la vista de su token |
| `linky` | Si hay cambios nuevos de Linky |

Cada área que falla trae `fallo`: `falta` (nunca se conectó), `vencida` (la credencial ya no sirve), `sin_respuesta` (el
servicio no contestó) o `revisar`. `doctor --only ripor` revisa solo una.

Para el servidor, quien administra revisa además `./servidor.sh estado` y los logs
([Monitoreo](GUIA-DE-ADMINISTRACION.md#monitoreo)).

## Problemas comunes y su arreglo

| Síntoma | Causa | Arreglo |
|---|---|---|
| `doctor`: «Sin organizaciones conectadas» o el token de Azure no funciona (401) | Token vencido, revocado o sin permisos | Crea un PAT (Full access, 90 días) y conéctalo: web **Conectores → Azure DevOps**, o `npm run linky -- azure connect --org https://dev.azure.com/<org> --primary` |
| El proyecto o la etiqueta no son los suyos | Salen de su actividad más reciente en Azure | Web: **Conectores → Azure DevOps → Ver tu proyecto, etiqueta y horario**. CLI: `npm run linky -- profile --set '{"proyecto":"<nombre>"}'` |
| Aviso de vencimiento del PAT | Faltan 7 días o menos | Crea un PAT nuevo y conéctalo de nuevo |
| `doctor`: «Sin sesión» en `ripor sesión` | La sesión de Ripor no existe o venció | En tu equipo: `npm run linky -- ripor login` |
| Tarjeta de Ripor en **Elige tu proyecto** / `doctor`: `ripor setup` | No hay un día reportado reciente de dónde tomarlo | Web: elegirlo en la tarjeta. CLI: `npm run linky -- ripor catalog` y luego `ripor setup` |
| `ripor journal` bloqueado | Una escritura a Ripor quedó incierta | `npm run linky -- ripor reconcile`; no repitas el registro hasta conciliar |
| Escritura incierta en Azure o Chat | Se perdió la respuesta al escribir | `azure task reconcile`, `reconcile --key <clave>` o `chat reconcile`; nunca reintentar a ciegas |
| «La huella aprobada no coincide» / «snapshot no coincide» | El preview cambió o es otro | Pide un preview nuevo, revísalo y apruébalo de nuevo |
| `doctor`: «Sin sesión de Google» | Falta `google login` o venció | En tu equipo: `npm run linky -- google login` |
| La ventana de `google login` no se cierra | Google pide confirmar la identidad | Complétalo en esa ventana; se cierra sola cuando Calendar carga |
| «Sin Calendar» en la propuesta de horas | Sin sesión de Google ni dirección iCal donde corre Linky | Conecta Google en tu equipo o la dirección iCal en **Conectores → Google**; la propuesta cuenta 0 h de reuniones hasta entonces |
| Google: «Sin señal» | El puente dejó de reportar por más de 15 minutos: la persona quitó el permiso, su activador se borró o Linky no se alcanza desde internet | **Volver a conectar Google**. Si les pasa a todas, revisa que la dirección pública responda y que el script siga compartido como Lector en la empresa |
| Google: «Por actualizar» | Linky no está abierta o el navegador no deja usar Google en un marco oculto | **Actualizar Google** y dejar abierta la pestaña. Si el navegador bloquea ventanas emergentes, permitirlas para Linky |
| Google: «Faltan permisos» | La persona dejó casillas sin marcar | **Volver a conectar Google** con todas marcadas |
| Un Excel de Drive: «hace falta la versión nueva del puente» o «Falta el permiso de Google Drive» | El puente publicado es anterior al Excel en Drive o la persona no aceptó Drive | El admin publica la versión nueva ([una versión nueva](PUENTE-DE-GOOGLE.md#publicar-el-puente-una-vez)) y la persona pulsa **Volver a conectar Google** |
| Un Excel de Drive: «El archivo cambió desde la vista previa» | Alguien lo guardó entre la vista previa y el permiso | Pedir el cambio otra vez: la vista previa nueva lee la última versión |
| Un cambio en una hoja «Sin confirmar» | Google no respondió si lo escribió | La persona mira la hoja y responde **Sí quedó** o **No quedó** en **Últimos cambios** |
| El botón de Ripor «No encuentro tu sesión» | No hay sesión en ese navegador | Iniciar sesión en ripor.co y pulsarlo otra vez, o usar la otra forma |
| «La dirección iCal ya no funciona» | Se restableció en Google Calendar | Copia la nueva y conéctala otra vez |
| «Lo pegado no trae la sesión de Ripor» | La petición copiada no es de `ripor.co` o no tenía la sesión abierta | Copia como cURL una petición a `ripor.co/u/horas` con la sesión abierta |
| `playwright-core no está instalado` | Falta una dependencia | `npm install` en la carpeta de Linky |
| «navegadores de Linky huérfanos» | Un navegador de Linky quedó vivo | `npm run linky -- cleanup` (solo toca el perfil de Linky) |
| Hay cambios nuevos de Linky | Actualización disponible | `git pull && npm install` (en el servidor: [Actualizaciones](GUIA-DE-ADMINISTRACION.md#actualizaciones)) |
| `npm install` falla con `EPERM` (Windows) | El asistente o la web de Linky tienen abiertos archivos de la carpeta | Cierra el asistente y la web local, y repite `npm install` |
| Web: la contraseña inicial o la que dio el admin no entra, o la olvidaste | Se escribió mal, ya la cambiaste o se perdió | El admin pone una nueva en **Personas → Contraseña nueva**; entras y Linky te pide cambiarla |
| Web: «cuenta bloqueada» | Demasiados intentos fallidos | Espera (vence solo) o el admin pulsa **Desbloquear** en **Personas** |
| Web: «Gmail y Google Chat funcionan solo desde Linky en tu equipo» | Es el comportamiento del servidor del área | Úsalos desde Linky en tu equipo; Calendar y Ripor se conectan en la web |
| Un video «dura más» del máximo | Pasa del tope que puso el admin | **Recortar** en el mismo chip, o el admin sube **Segundos por video** en **Inteligencia artificial** |
| Un video: «Tu navegador no puede abrir el formato» | Suele ser HEVC, el de los iPhone en «Alta eficiencia» | Exportarlo como MP4 (H.264). En el iPhone, **Ajustes → Cámara → Formatos → Más compatible** para los siguientes |
| Un video: «No se pudo comprimir» | Cuadros dañados, o el codificador del equipo falló | **Reintentar**; si se repite, exportarlo de nuevo o probar en Chrome o Edge |
| Web: la sesión se cerró | Vence a los 7 días o a las 12 h sin uso | Entra de nuevo |
| Web: error 429 | Demasiadas peticiones en un minuto | Espera un minuto y reintenta |
| Web no abre o no carga | Servicio caído o certificado | Admin: `npm run servidor:ps`, logs de `linky-web` y `proxy`; certificado: [instalación](GUIA-DE-ADMINISTRACION.md#instalación-en-el-servidor) |
| La web no arranca tras actualizar | Falta la clave maestra o la base es de una versión más nueva | Admin: la clave en `.secrets/master.key`; la base no puede ir hacia atrás: restaurar con [Respaldos](GUIA-DE-ADMINISTRACION.md#respaldos) |
| La web no arranca: «no llegó su clave maestra» o «no abre los datos cifrados» | Falta la clave de la base o llegó otra (p. ej. el llavero del sistema se reinició) | Poner la original con `LINKY_WEB_MASTER_KEY_FILE=<archivo>`; Linky no crea otra sobre datos existentes ([Secretos y clave maestra](GUIA-DE-ADMINISTRACION.md#secretos-y-clave-maestra)) |
| Faltan conversaciones o recuerdos, o un conector pide volver a conectar | Datos cifrados con otra clave maestra: se omiten | Admin: `npm run web:mantenimiento -- ilegibles` (en el servidor, `./servidor.sh ilegibles`) los lista; con `--si`, respaldo y los borra |
| Una Task o el reporte de Ripor se registró mal | Error de la propuesta | No lo edites a mano: pide corregir con un preview nuevo (`ripor preview --update <id>`, `azure task preview --id <Task>`) |

## Escalamiento

1. **La persona** ejecuta `doctor` y `alerts` y aplica el arreglo exacto. Si queda en verde, termina.
2. Si no, reporta al **responsable de Linky del área** con los datos de [Cómo reportar](#cómo-reportar).
3. El responsable revisa servicios, logs y **Personas → Auditoría**; resuelve cuentas, bloqueos, secretos y
   actualizaciones.
4. Si es un error del producto (falla con una configuración correcta, o `doctor` no la detecta), lo escala a
   **mantenimiento** con una incidencia en el repositorio: pasos para reproducirlo, versión (`git rev-parse --short HEAD`),
   salida de `doctor` y logs sin secretos.
5. Incidente de seguridad (token o contraseña expuestos, acceso no esperado en la auditoría): atención inmediata del
   responsable, antes que cualquier otro caso. Se reemplaza el secreto expuesto y se revisa **Personas → Secretos**.

## Tiempos

Objetivos de atención en horario laboral (lunes a viernes, festivos de Colombia aparte):

| Prioridad | Ejemplo | Primera respuesta | Meta de solución |
|---|---|---|---|
| Alta | El servidor no abre para nadie; secreto expuesto; una escritura incierta sin conciliar | 1 hora | Mismo día |
| Media | Una persona no puede registrar su día (token, sesión, perfil) | 4 horas | 1 día hábil |
| Baja | Duda de uso, mejora o error sin impacto en el registro | 1 día hábil | 5 días hábiles |

El registro del día en Ripor y Azure es diario: cualquier caso que impida registrarlo la misma jornada sube a prioridad
media como mínimo.
