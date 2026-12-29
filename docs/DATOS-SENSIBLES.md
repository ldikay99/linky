# Datos sensibles: clasificación, cifrado, retención y borrado

Cada dato que Linky toca (fuentes en [FUENTES-DE-DATOS.md](FUENTES-DE-DATOS.md)), dónde vive y cómo se protege. Lo
que el código aún no cumple está en [Pendiente](#pendiente). `<datos>` es el directorio de Linky de la persona
(`~/.linky`, o `users/<id>/linky` en la web en modo `multi`).

## Niveles

| Nivel | Qué es | Regla |
|---|---|---|
| **Secreto** | Da acceso a una cuenta en nombre de la persona | Nunca en claro en disco, logs, base de datos, repositorio ni mensajes; no se muestra después de guardarse |
| **Personal confidencial** | Contenido del trabajo o la comunicación de una persona | Cifrado por persona o en su carpeta privada; solo la persona lo ve |
| **Interno** | Configuración y metadatos sin contenido personal | Protegido por permisos de archivo o de la base |
| **Público** | Código y documentación de Linky | Repositorio |

## Clasificación

| Dato | Nivel | Dónde vive | Protección |
|---|---|---|---|
| PAT de Azure | Secreto | Llavero del sistema o bóveda | Llavero del sistema operativo; en la bóveda, AES-256-GCM con clave por persona |
| Cookie de sesión de Azure (`azure login`) | Secreto | Llavero o bóveda | Igual que el PAT |
| Cookies de sesión de Ripor | Secreto | Llavero o bóveda | Igual que el PAT |
| Sesión de Google | Secreto | Perfil del navegador de Linky (`<datos>/browser-profiles/`) | Carpeta de la persona fuera del repositorio; cookies cifradas por el navegador |
| Permiso de la cuenta de Google (refresh token de «Continuar con Google») | Secreto | Llavero o bóveda | Igual que el PAT; solo lectura de Calendar y Gmail. Desconectar lo borra y lo revoca en Google. El de acceso dura una hora y no se escribe a disco |
| Cuentas de Google adicionales (solo lectura) | Secreto | Cada una aparte: su perfil (`<datos>/browser-profiles/google-<id>`), su permiso o su dirección iCal en el llavero o la bóveda | Igual que los de la principal, sin compartir cookies ni permisos. `<datos>/google-cuentas.json` (`0600`) guarda solo el correo, la forma de conexión y la fecha |
| Llave del puente de Google de cada persona | Secreto | Sus propiedades en Apps Script; en la base, solo su huella | 256 bits al azar, en la cabecera `Authorization` sobre `https`; se revoca al desconectar, desactivar la cuenta, cambiar su correo o borrar sus datos |
| Código para conectar Google o Ripor | Secreto | En la base, solo su huella | Un solo uso, 10 minutos y una sola persona |
| Enlace entrante de un espacio de Google Chat | Secreto | Base de la web (`chat_spaces`) | AES-256-GCM con la clave de quien lo puso; solo `https://chat.googleapis.com`; no se vuelve a mostrar |
| Dirección secreta iCal de Google Calendar | Secreto | Llavero o bóveda | Igual que el PAT; la web no la devuelve y su clave (`private-…`) se redacta de los errores. Quien la tiene lee el calendario: si se filtra, se restablece en Google Calendar |
| Clave maestra de la web | Secreto | Llavero, variable de entorno o secreto de Docker (`.secrets/master.key`, `0600`) | Nunca en la base ni en los datos |
| Llaves de las conexiones de IA, varias por proveedor (panel del admin) | Secreto | Base de la web (`ai_connections`) | AES-256-GCM con la clave de la plataforma derivada de la maestra y la conexión como dato asociado; nunca vuelven a salir, solo su comienzo enmascarado |
| Clave del proveedor de IA por entorno y contraseñas de PostgreSQL | Secreto | Variable de entorno o `.secrets/` (carpeta `0700`) | Fuera de git; montadas como secretos de Docker |
| Contraseña de la web (`multi`) | Secreto | En la base, solo su hash | argon2id con sal por contraseña |
| Contraseña inicial de una cuenta | Secreto | En la base, solo su hash (como cualquier contraseña) | La pone el admin o la genera `web:cuentas` y se muestra una vez; la persona la cambia al entrar (`users.must_change_password`) |
| Cookie de sesión de la web y token CSRF | Secreto | En la base, el hash de cada uno | `httpOnly`, `SameSite=Strict`, `Secure`; se redactan de los logs |
| Conversaciones del chat | Personal confidencial | Base de la web | AES-256-GCM, clave por persona y propósito, id del registro como dato asociado |
| Adjuntos y fotos de evidencia | Personal confidencial | Carpeta de adjuntos de la web | Un archivo cifrado por adjunto, nombre aleatorio, `0600`; tipo real verificado por contenido (los comprimidos se rechazan); las imágenes HEIC, AVIF, TIFF, BMP, ICO y RAW se guardan ya convertidas a JPEG o PNG; cuota por persona |
| Contenido de los documentos que arma el asistente | Personal confidencial | Base de la web (`file_docs`) | AES-256-GCM con la clave de la persona, id del archivo como dato asociado; se borra con su archivo |
| Texto leído de los adjuntos (también el de fotos y hojas escaneadas con OCR en el servidor), vistas abiertas y tablas consultadas | Personal confidencial | Solo en memoria del servidor (hasta 24, 128 y 96 MB en total) | Se calcula en un hilo aparte con tiempo (45 a 90 s) y memoria (768 MB) acotados; nunca se escribe a disco; se olvida al reiniciar, al borrar la conversación y, las vistas, tras 10 minutos sin uso |
| Memoria y fragmentos de conversaciones (texto y vector) | Personal confidencial | Base de la web | Cifrados como las conversaciones; la memoria rechaza lo que parezca un secreto |
| Mensajes entre personas y solicitudes al líder | Personal confidencial | Base de la web (`people_messages`, `leader_requests`) | AES-256-GCM con la clave de quien escribe o pide, id del registro como dato asociado; solo lo ven quien escribe y quien recibe |
| Automatizaciones, su historial, sus plantillas y avisos | Personal confidencial | Base de la web (`automations`, `automation_runs`, `automation_templates`, `automation_template_shares`, `notices`) | AES-256-GCM con la clave de la persona dueña, id del registro como dato asociado. La vista previa que espera permiso va a la carpeta de trabajo de la persona y se borra al decidir |
| Eventos del calendario | Personal confidencial | Solo en memoria durante la consulta; con el puente, base de la web (`google_data`); leídos con el navegador, 5 minutos en `<datos>/calendar-dia.json` | La exportación ZIP o el iCal se leen en memoria. Con el puente, AES-256-GCM con la clave de la persona; al comando llegan en un archivo cifrado con una llave de esa llamada, que se borra al terminar. El día leído con el navegador va con AES-256-GCM y una clave propia en el llavero o la bóveda de la persona (`0600`); pasados los 5 minutos no se usa y se descarta en la siguiente lectura |
| Correos del día (asunto, personas, fragmento) | Personal confidencial | Solo en memoria durante la consulta; con el puente, base de la web (`google_data`), sin fragmento | Igual. El puente usa el permiso `gmail.metadata`: Google no le entrega el cuerpo. Sin el puente, el cuerpo completo solo se lee de los correos de Azure sobre el PAT |
| Hojas de cálculo: vínculos, con quién se comparten, lecturas y cambios | Personal confidencial | Base de la web (`sheets`, `sheet_shares`, `google_tasks`) | AES-256-GCM con la clave de su dueña (lo compartido, con la de quien comparte; lo ven las dos) |
| Excel guardado en Drive (el archivo vinculado) | Personal confidencial | Solo en memoria del servidor, el último leído de cada archivo; nunca en la base ni en disco | Se abre en el hilo aislado; a la persona y al asistente solo llegan sus filas |
| Previews de escrituras (`last-*.json`; en la web, `preview-*.json` y `ripor-preview-*.json`) | Personal confidencial | `<datos>`; en la web, `scratch/` de la persona en `LINKY_WEB_DATA_DIR` | `0600`, escritura atómica |
| Journal de Ripor (`ripor-journal.json`) y registro de operaciones de Azure (`idempotency.json`) | Personal confidencial | `<datos>` | `0600` |
| Borradores de mensajes del día (`drafts/`) | Personal confidencial | `<datos>` | Carpeta `0700`, archivos `0600` |
| Chat de reporte y ejemplos de mensajes propios (`chat.json`) | Personal confidencial | `<datos>` | `0600` |
| Adjuntos de reuniones descargados | Personal confidencial | `<datos>/evidence/<fecha>/` | Carpeta `0700`, archivos `0600` |
| Copias descifradas de adjuntos de la web (fotos de evidencia) | Personal confidencial | `scratch/evidence/<adjunto>/` en `LINKY_WEB_DATA_DIR` | `0600`; se borran al terminar el turno que las descifró y al arrancar el servidor |
| Perfil (rol, proyecto, horario) | Interno | `<datos>/profile.json`; lo cambiado antes de conectar Azure, `perfil-pendiente.json` | `0600` |
| Organizaciones de Azure y vencimiento del PAT | Interno | `<datos>/azure-orgs.json` | `0600`; sin el token |
| Formato aprobado de HU y Tasks | Interno | `<datos>/azure-style.json` | `0600` |
| Perfil de Ripor y respuestas de configuración | Interno | `<datos>/ripor-profile.json`, `ripor-setup-answers.json` | `0600` |
| Clasificación de reuniones | Interno | `<datos>/calendar.json` | `0600` |
| Mensajes de chat enviados (hash, estado, fecha y destino; el texto solo mientras el envío está incierto) | Personal confidencial | `<datos>/chat-sent.json` | `0600`; el texto se borra al conciliar |
| Repositorios y correos de autor | Interno | `<datos>/dev.json` | `0600`; remotos sin credenciales |
| Acceso a GitHub (por código o token) | Secreto | Llavero o bóveda cifrada de la persona (`github.token`) | Nunca en archivos ni registros; el código de sondeo de «Conectar con GitHub» también va cifrado y se borra al terminar |
| Cuentas de GitHub, sus correos y lo leído de cada día | Interno | `<datos>/github.json`, `<datos>/cache/github/` | `0600`; sin tokens |
| Intentos fallidos de inicio de sesión | Interno | Base de la web | Por hash del correo y de la IP; se olvidan tras un día sin fallos |
| Intentos de ingreso (Personas → Ingresos) | Interno | Base de la web (`login_attempts`) | Persona, resultado, dirección IP, navegador y sistema; solo los ve el admin. Si el correo no es de una cuenta, no se guarda |
| Equipos conocidos | Interno | Base de la web (`known_devices`) | Hash de la cookie, navegador y sistema; la cookie no da acceso a nada |
| Auditoría de acciones | Interno | Base de la web | Acción, resultado, conteos, ids de las personas afectadas y ruta de los accesos denegados; sin contenido |
| Registro de uso del asistente | Interno | Base de la web (en la auditoría de acciones) | Persona, fecha, categoría (ajeno, dañino, identidad, tope o sin revisar) y dónde se frenó; nunca el texto. Lo ven owner y admin, y cada persona sabe que existe en **Uso del asistente**. Si alguien da a entender que puede hacerse daño, no se registra |
| Auditoría de accesos a secretos | Interno | Base de la web (`secret_access`); sin la web, `<datos>/secrets/access-log.jsonl` | Proceso, persona, nombre lógico del secreto, acción, resultado y almacén; nunca el valor. Archivo local `0600` |
| Código, skills y documentación | Público | Repositorio | Escáner de secretos en el pre-commit y el CI |

En Windows, `<datos>` queda en el perfil del usuario (`%USERPROFILE%\.linky`), con los permisos de esa cuenta; en
Docker (Linux) aplican `0600` y `0700`.

## Lo que sale de Linky

| Destino | Qué recibe |
|---|---|
| Azure DevOps y Ripor | Lo que la persona aprueba en el preview |
| Google Chat | El mensaje de inicio o cierre aprobado |
| Hojas de cálculo de Google | Las celdas aprobadas |
| Excel guardado en Drive | El archivo con las celdas aprobadas, como versión nueva del mismo archivo (o la versión anterior, si al comprobarlo no cuadra) |
| GitHub | Solo consultas de lectura con el acceso de la persona. Linky solo lee: nunca crea, cambia ni borra nada en GitHub (el cliente bloquea cualquier escritura antes de enviarla) |
| Proveedor de IA de la web | Mensajes, adjuntos enviados (o su texto leído y, de un PDF escaneado, la imagen de las hojas que se leen; el audio, su transcripción si el servidor transcribe; de un video, solo su nombre, duración y peso) y resultados de herramientas del turno; nunca secretos |
| El mismo proveedor, para revisar el uso | Cada mensaje con un extracto de los anteriores, el texto que el asistente va a escribir o enviar, y los recuerdos. No los mensajes que una persona le escribe a otra a mano |
| Proveedor de embeddings (`LINKY_EMBED_PROVIDER`) | Texto de la memoria, de los fragmentos de conversación y de cada mensaje (para buscar recuerdos, herramientas y reglas) |
| OpenAI, con `LINKY_STT_PROVIDER=openai` | Audio del dictado |

Los videos se comprimen en el equipo de la persona: el original no llega a Linky. El resultado se guarda cifrado como los demás adjuntos, sin
la ubicación, el modelo del teléfono ni las demás etiquetas de la grabación, y ni su imagen ni su sonido salen hacia un modelo.

## Cifrado

### En reposo

| Dato | Cómo se cifra | Clave |
|---|---|---|
| Títulos, transcripciones e historial de conversaciones | AES-256-GCM, IV aleatorio de 12 bytes, columna e id del registro como dato asociado | `data` de la persona |
| Aprobaciones pendientes y nombres de adjuntos | Igual | `data` de la persona |
| Memoria y fragmentos (texto y vector) | Igual | `data` de la persona |
| Índice de búsqueda de la memoria (términos y recuerdo normalizado) | HMAC-SHA256: la base busca sin ver las palabras | `memory-mac` de la persona |
| Huella de cada adjunto | HMAC-SHA256 del contenido | `files-mac` de la persona |
| Contenido de adjuntos | Un archivo por adjunto, id como dato asociado; nombre aleatorio en una carpeta por persona derivada de `files-mac`; escritura atómica | `files` de la persona |
| Secretos de Linky en la bóveda (`<datos>/secrets/vault.json`) | AES-256-GCM, nombre del secreto como dato asociado | `vault` de la persona, solo por entorno (`LINKY_VAULT_KEY`) |
| Secretos de Linky en el equipo de la persona | Llavero del sistema operativo | La del sistema |

- Las claves por persona salen de la clave maestra con HKDF-SHA256 (sal: id de la persona; contexto: propósito y
  versión). Quien tiene el servidor y la clave maestra puede derivarlas.
- Cada dato cifrado lleva un byte de versión, para cambiar de algoritmo o de clave.
- Quedan en claro en la base: ids, fechas, rol, nombre y correo de la persona; tipo, tamaño y nombre en disco de cada
  adjunto; estado de las aprobaciones; la auditoría y los accesos a secretos.
- Los adjuntos del formato anterior (`files/<persona>/<id>.bin`, huella SHA-256) se recifran al arrancar la web y en
  cada pasada horaria.
- El archivo de la base (SQLite) no va cifrado como un todo: se protege el contenido, no los metadatos.

### En tránsito

- Fuera de loopback la web no arranca sin `LINKY_WEB_PUBLIC_URL` en `https` (detrás de un proxy TLS), salvo
  `LINKY_WEB_ALLOW_HTTP=1` en un contenedor publicado solo en el loopback del anfitrión.
- Con `https` se envía HSTS de un año con subdominios; la cookie de sesión siempre es `Secure`.
- Publicada en internet, el certificado es de una autoridad pública y la sesión viaja en una cookie con prefijo `__Host-`.
- En el servidor del área, el proxy acepta TLS 1.2 y 1.3; el tramo sin TLS queda en la red de Docker del anfitrión.
- PostgreSQL fuera de loopback: TLS con `verify-full`; sin TLS solo con `LINKY_WEB_DATABASE_ALLOW_PLAINTEXT=1`.
- Azure DevOps (solo organizaciones `https`), Ripor y Google se consultan por `https`.

### Claves

- Clave maestra de 32 bytes: por `LINKY_WEB_MASTER_KEY`, por archivo (`LINKY_WEB_MASTER_KEY_FILE`) o, en el equipo de
  la persona, por el llavero del sistema (se crea solo si la base no tiene nada cifrado).
- Al arrancar, la clave se comprueba contra un testigo cifrado en la base (o, en una base anterior, contra una muestra
  de sus filas): sin clave con datos cifrados, o con otra clave, la web no arranca. Las filas que no abren con la clave
  actual se omiten en las lecturas y se cuentan en el log sin datos; `npm run web:mantenimiento -- ilegibles` las lista
  y, con `--si`, las borra tras un respaldo.
- En modo `multi` o con bóveda, la web no arranca sin clave maestra por entorno.
- `docker:init` la crea una sola vez con `0600`, no la imprime y no la reemplaza: cambiarla deja ilegibles los datos.
- Las claves derivadas viven en la memoria del proceso; la de la bóveda pasa al CLI por `LINKY_VAULT_KEY` en cada
  llamada. Un proceso caliente del CLI es de una sola persona y borra su entorno al terminar cada una.

### Acceso a secretos

- Un solo servicio (`openSecretStore` en `agent/lib/security/secretStore.ts`) guarda y lee PATs y cookies de Azure y
  Ripor en el CLI, el MCP y la web. La clave maestra pasa por el llavero con la misma auditoría.
- Cada lectura, escritura y borrado queda registrado: proceso (`web`, `cli`, `mcp`) y su pid, persona, secreto por
  nombre de una lista fija (`azure.pat`, `azure.web-session`, `ripor.session`, `web.master-key`, `web.vault-key`,
  `ai.api-key`, `database.password`, `other`), con ámbito opcional (`azure.pat:<organización>`), acción (`read`,
  `write`, `delete`), resultado (`ok`, `missing`, `error`) y almacén.
- El registro no tiene campo para el valor. Al pasar a la base se descarta un registro con campos de más o con un nombre
  fuera de la lista; PostgreSQL valida lo mismo con `CHECK`.
- En la web va a la tabla `secret_access` (un disparador impide modificar filas; el admin la consulta en
  Personas → Secretos). Cada llamada al CLI escribe sus accesos en un archivo propio que pasa a la base y se borra.
- Sin la web va a `<datos>/secrets/access-log.jsonl` (rota a los 512 KB y conserva el anterior); se consulta con
  `npm run linky -- secrets audit`.

### Lo que nunca se guarda

| Dato | Cómo se evita |
|---|---|
| PAT, cookies y sesiones en claro | Llavero o bóveda cifrada; la bóveda no escribe su clave a disco |
| Clave maestra en la base o en los datos | Solo entorno, archivo de secreto o llavero |
| Contraseñas de la web en claro | En la base solo el hash argon2id |
| Id de sesión y CSRF en claro | En la base solo su hash SHA-256 |
| Secretos en la memoria | Se rechaza lo que parezca un token, una clave privada o una contraseña |
| Cookies, `authorization` y CSRF en los logs | El logger los redacta |
| Trazas y rutas internas en respuestas de error | Solo sale un mensaje corto y conocido |

## Retención

La Ley 1581 de 2012 pide tratar los datos personales solo para su finalidad y con medidas de seguridad (art. 4) y da a
la persona el derecho de pedir su supresión (art. 8). El registro oficial del trabajo vive en Azure DevOps y Ripor;
Linky guarda una copia de trabajo. La columna **Propuesto** está pendiente de aprobación del responsable del área.

| Dato | Actual | Propuesto |
|---|---|---|
| Sesión de la web | 7 días y 12 h sin uso (configurables); purga cada hora y al cerrar sesión | Igual |
| Intentos fallidos | Se olvidan tras un día sin fallos; purga horaria | Igual |
| Intentos de ingreso | 90 días, hasta 50.000 filas | Igual |
| Equipos conocidos | 400 días sin uso, o al cambiar la contraseña | Igual |
| Conversación (con aprobaciones y fragmentos) | Sin plazo; la lista muestra las 200 más recientes | 12 meses desde su última actualización |
| Recuerdos | Sin plazo; la persona los borra | Mientras la cuenta exista |
| Adjuntos | 365 días desde la carga; con la conversación que los usa; 24 h si ninguna los usa. Purga al arrancar y cada hora | Igual |
| Copias descifradas de adjuntos (`scratch/evidence`) | Lo que dura un turno del chat; ninguna sobrevive a un reinicio | Al terminar el turno; las que queden, al arrancar |
| Preview del día en la web (`scratch/preview-*.json`) | Sin plazo | Se borra al aplicar o rechazar; máximo 7 días |
| Preview de Ripor en la web (`scratch/ripor-preview-*.json`) | Se borra al aplicar, al pedir otra vista previa o si la nueva falla | Igual; máximo 7 días |
| Previews del CLI (`last-*.json`) | Se reemplazan con el siguiente del mismo tipo | Se borran al aplicar; máximo 7 días |
| Journal de Ripor | Sin límite | Cerradas: 90 días; abiertas: hasta conciliarlas |
| Registro de operaciones de Azure y de mensajes de chat | Sin plazo | 90 días |
| Adjuntos de reuniones (`evidence/<fecha>/`) | Sin plazo | 30 días |
| Calendario y correos que trae el puente | 7 días desde que se leyeron; al desconectar. Purga cada hora | Igual |
| Cambios en hojas de cálculo | 30 días; los que están sin confirmar, hasta que la persona lo diga. Lecturas y propuestas sin aplicar, un día | Igual |
| Perfil del navegador de Linky | Mientras exista la carpeta | Se borra al desconectar o al retirar a la persona |
| Tokens y sesiones de servicios | Hasta desconectar o vencer | Igual |
| Auditoría (con el registro de uso) y accesos a secretos en la base | Sin plazo | 12 meses |
| Registro local de accesos a secretos | Rota a los 512 KB | Igual |
| Logs del servidor | En Docker, 3 archivos de 10 MB | 30 días como máximo |
| Respaldos | Cada 24 h; se conservan los 7 más recientes | Igual (`LINKY_WEB_RESPALDO_CADA_H`, `LINKY_WEB_RESPALDO_RETENER`) |

## Borrado

### Lo que borra la persona

| Acción | Qué borra | Qué no borra |
|---|---|---|
| Borrar una conversación | La conversación, sus aprobaciones, sus fragmentos de memoria y los adjuntos que solo ella usa | Sus previews (del día y de Ripor) y las copias descifradas en `scratch` |
| Borrar un recuerdo o todos | Los recuerdos | Los fragmentos (se van con su conversación) |
| Borrar mis datos | Conversaciones, aprobaciones, memoria, adjuntos y, si tiene espacio propio en la web (`users/<id>`), ese espacio completo: bóveda, perfiles del navegador, previews, journals, adjuntos de reuniones y `scratch`. Antes cierra sus navegadores de Linky. En la base, además, recordatorios, mensajes que escribió y solicitudes que envió, automatizaciones con su historial, sus plantillas (y lo que compartió de ellas), avisos, la llave del puente de Google con lo que trajo, sus hojas vinculadas y su enlace de Google Chat. La auditoría guarda los conteos | La cuenta y sus sesiones; los mensajes que recibió, cifrados con la clave de quien los escribió |
| Desconectar Azure (`azure logout --org`) | El PAT de esa organización, su cookie de sesión, la cookie de sesión anterior a las organizaciones y su registro | El PAT sin organización (cuenta `pat`) y el token en Azure, hasta que la persona lo revoque |
| Desconectar Ripor | La sesión guardada | La sesión en ripor.co |
| Desconectar Google | Cierra la sesión de Google en el perfil. Con el puente, borra la llave y lo leído; el puente quita su activador en la siguiente vuelta | La carpeta del perfil. El permiso en Google se quita en myaccount.google.com/permissions |
| Desconectar una cuenta de Google adicional | Cierra su sesión o revoca su permiso, borra su perfil o su dirección iCal y la quita de la lista | La cuenta principal y las demás adicionales |

- Owner en el equipo de la persona usa su `~/.linky` de siempre (en `multi` y en `single`): "Borrar mis datos" no toca esa carpeta ni sus credenciales
  y en disco borra solo `scratch/<id>`.
- Con entradas `pending` o `unknown` en `ripor-journal.json`, `idempotency.json` o `chat-sent.json` (el envío se
  marca `unknown` antes de publicar y pasa a `sent` al verse en el chat) del espacio de Linky de la persona, "Borrar
  mis datos" responde 409 y no borra nada hasta conciliarlas (`ripor reconcile`, `azure task reconcile`,
  `chat reconcile`; en la web, pidiéndolo en el chat). Uno de esos archivos dañado o ilegible cuenta como una
  escritura incierta.
- El borrado en disco no sale de la carpeta de la persona: compara rutas reales y, ante un enlace, quita el enlace y
  no su destino (`web/server/files/safeRemove.ts`).

### Retiro de una persona

El admin desactiva la cuenta en Personas: no inicia sesión y se borran sus sesiones. La persona revoca su
PAT en Azure DevOps y cierra Ripor y Google en cada servicio; Linky no puede revocarlos por ella. El borrado de la
cuenta completa está [pendiente](#pendiente); la regla es borrarla en 15 días hábiles como máximo (plazo de la Ley
1581 para atender un reclamo, art. 15), salvo un motivo documentado del responsable.

Borrado de cuenta completa, cuando exista:

| Dónde | Qué |
|---|---|
| Base | La fila de la persona; en cascada, sus sesiones, contraseña, conversaciones, adjuntos, aprobaciones y memoria |
| Disco | Su carpeta de adjuntos, `scratch` y `users/<id>/` completo |
| Claves | Su clave por persona (con envoltura), para que lo que quede en respaldos no se pueda leer |
| Auditoría | Se conserva con el id interno, que ya no se asocia a nadie |

Verificación: Linky cuenta lo que queda de esa persona en cada tabla y carpeta (todo en cero) y la auditoría registra
quién borró, cuándo y los conteos. La prueba `web/tests/store.test.ts` ya hace ese conteo en PostgreSQL tras un
`DELETE FROM users`.

### Respaldos

El servidor respalda la base, los adjuntos y la bóveda de cada persona cada 24 horas y conserva los 7 más recientes
([web/README.md](../web/README.md#respaldos-y-restauración)).

- Lo cifrado sigue cifrado en el respaldo. La clave maestra no va en él y se guarda aparte: un respaldo sin ella no se
  puede leer.
- Cada respaldo se verifica con sus huellas y con una prueba de restauración aparte, que queda en la auditoría.
- Un dato borrado desaparece cuando vence el último respaldo que lo tenía (a los 7 días con la configuración por
  defecto), o antes si se destruye su clave por persona.
- Se restaura solo con el comando y sobre una carpeta vacía.

## Pendiente

| Falta | Dónde |
|---|---|
| Purga de entradas cerradas del journal de Ripor | `agent/lib/ripor/journal.ts` |
| Borrar el preview del día de la web al aplicar, rechazar o borrar la conversación | `web/server/linky/tools.ts` |
| Paginación de conversaciones más allá de las 200 recientes | `web/server/store/` |
| Purga por plazo de conversaciones, auditoría y archivos locales | `web/server/index.ts` |
| Borrado de cuenta completa | `web/server/store/`, `web/server/security/admin.ts` |
| Envoltura de claves por persona (tabla `user_keys`) | `web/server/security/crypto.ts` |
| Rotación de la clave maestra | `web/server/security/crypto.ts` |
| Borrar el perfil del navegador al desconectar Google o Ripor | `agent/lib/cli/googleCmd.ts`, `riporHttp.ts` |
| Respaldos en un disco distinto del de los datos (`LINKY_RESPALDOS_DIR`) | Despliegue |
| Disco del servidor cifrado (cubre metadatos, temporales y perfiles del navegador) | Despliegue |
