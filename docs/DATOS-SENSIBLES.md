# Datos sensibles: clasificación, cifrado, retención y borrado

Clasificación de cada dato que Linky toca (ver `FUENTES-DE-DATOS.md`), dónde vive hoy y cómo se protege. Sobre esta
base se definen las reglas de cifrado, retención y borrado de la versión multiusuario.

## Niveles

| Nivel | Qué es | Regla general |
|---|---|---|
| **Secreto** | Da acceso a una cuenta en nombre de la persona | Nunca en claro en disco, logs, base de datos, repositorio ni mensajes; nunca se muestra después de guardarse |
| **Personal confidencial** | Contenido del trabajo o la comunicación de una persona | Cifrado por persona; solo la persona lo ve |
| **Interno** | Configuración y metadatos sin contenido personal | Protegido por permisos de archivo o de la base; visible para la persona y, si aplica, para el administrador |
| **Público** | Código y documentación de Linky | Repositorio |

## Clasificación

| Dato | Fuente | Nivel | Dónde vive hoy | Protección actual |
|---|---|---|---|---|
| Token personal de Azure (PAT) | Azure DevOps | Secreto | Llavero del sistema o bóveda cifrada | Llavero del sistema operativo; en servidor, AES-256-GCM con clave derivada por persona |
| Cookie de sesión de Azure | Azure DevOps | Secreto | Llavero | Igual que el PAT |
| Cookies de sesión de Ripor | Ripor | Secreto | Llavero | Igual que el PAT |
| Sesión de Google (perfil del navegador de Linky) | Google | Secreto | Perfil del navegador en `~/.linky` | Carpeta de la persona fuera del repositorio |
| Clave maestra de la web | Linky | Secreto | Llavero, variable de entorno o secreto de Docker | Nunca se escribe en la base ni en los datos |
| Contraseña de la web (modo `multi`) | Persona | Secreto | En la base, solo su hash | argon2id con sal por contraseña; nunca en logs ni en la auditoría |
| Enlace para fijar la contraseña | Linky | Secreto | Navegador de la persona; en la base, su hash SHA-256 | Un solo uso, 72 h; el token va después de `#` y no llega al servidor al abrir la página |
| Cookie de sesión de la web y token CSRF | Linky | Secreto | Navegador; en la base, el hash del id de sesión y el del CSRF | `httpOnly`, `SameSite=Strict`, `Secure`; el CSRF se deriva del id de sesión; se redactan de los logs |
| Intentos fallidos de inicio de sesión | Linky | Interno | Base de datos de la web | Por hash del correo y de la IP, nunca en claro; se borran tras un día sin fallos |
| Conversaciones del chat | Linky web | Personal confidencial | Base de datos de la web | AES-256-GCM, clave por persona y propósito (HKDF), id del registro como dato asociado |
| Adjuntos y fotos de evidencia | Persona | Personal confidencial | Carpeta de adjuntos de la web | Un archivo cifrado por adjunto con nombre aleatorio, permisos `0600`; tipo real verificado por contenido; cuota por persona |
| Memoria y fragmentos de conversaciones (texto y vectores) | Linky web | Personal confidencial | Base de datos de la web | Cifrados como las conversaciones; la memoria rechaza lo que parezca un token |
| Eventos del calendario | Google Calendar | Personal confidencial | Solo en memoria durante la consulta | El ZIP exportado se borra al leerlo |
| Correos del día (asunto, personas, fragmento) | Gmail | Personal confidencial | Solo en memoria durante la consulta | No se descarga el cuerpo completo |
| Previews de escrituras (`last-*.json`) | Linky | Personal confidencial | `~/.linky` | Fuera del repositorio; permisos `0600` salvo dos previews (ver Brechas) |
| Bitácora de Ripor y control de duplicados | Linky | Personal confidencial | `~/.linky` | Fuera del repositorio; control de duplicados con `0600`, bitácora sin permisos propios (ver Brechas) |
| Adjuntos de reuniones descargados | Google Drive | Personal confidencial | `~/.linky/evidence/<fecha>/` | Fuera del repositorio; carpeta `0700` |
| Perfil (rol, proyecto, horario) | Persona | Interno | `~/.linky/profile.json` | Permisos `0600` |
| Organizaciones de Azure y vencimiento del token | Linky | Interno | `~/.linky/azure-orgs.json` | Permisos `0600`; sin el token |
| Formato aprobado de HU y Tasks | Persona | Interno | `~/.linky/azure-style.json` | Permisos `0600` |
| Clasificación de reuniones | Persona | Interno | `~/.linky/calendar.json` | Permisos `0600` |
| Repositorios y correos de autor | Persona | Interno | `~/.linky/dev.json` | Permisos `0600`; remotos sin credenciales |
| Auditoría de acciones | Linky web | Interno | Base de datos de la web | Solo acción, resultado y fecha; sin contenido |
| Auditoría de accesos a secretos | Linky | Interno | Base de datos de la web (`secret_access`); sin la web, `~/.linky/secrets/access-log.jsonl` | Proceso, persona, secreto por nombre lógico, acción y resultado; nunca el valor. Archivo local con permisos `0600` |
| Código, skills y documentación | Linky | Público | Repositorio | Escáner de secretos en el pre-commit |

## Lo que sale de Linky

| Destino | Qué recibe | Nivel |
|---|---|---|
| Azure DevOps y Ripor | Lo que la persona aprueba en el preview | Personal confidencial (queda en el sistema de la empresa) |
| Proveedor de IA | Mensajes, adjuntos enviados y resultados de herramientas del turno | Personal confidencial; nunca secretos |
| Google Chat | Mensaje de inicio o cierre aprobado | Personal confidencial |

## Cifrado

Cada parte separa lo que **hay hoy** (sale del código) de las **reglas a implementar** para el servidor del área.

### En reposo

Hoy:

| Dato | Cómo se cifra | Clave |
|---|---|---|
| Títulos, transcripciones e historial de conversaciones | AES-256-GCM, IV aleatorio de 12 bytes, id del registro como dato asociado | Clave `data` de la persona |
| Aprobaciones pendientes y nombres de adjuntos | Igual | Clave `data` de la persona |
| Huella de cada adjunto | HMAC-SHA256 del contenido | Clave `files-mac` de la persona |
| Memoria y fragmentos (texto y vector) | Igual; el vector también se cifra | Clave `data` de la persona |
| Contenido de adjuntos | Un archivo cifrado por adjunto, id del adjunto como dato asociado; nombre aleatorio, en una carpeta por persona con nombre derivado de su clave `files-mac`; escritura atómica (temporal y renombre) | Clave `files` de la persona |
| Secretos de Linky en servidor (PAT, cookies de Azure y Ripor) | Bóveda `secrets/vault.json`, AES-256-GCM, nombre del secreto como dato asociado | Clave `vault` de la persona, solo por entorno |
| Secretos de Linky en el equipo de la persona | Llavero del sistema operativo | La del sistema |

- Las claves por persona salen de la clave maestra con HKDF-SHA256 (sal: id de la persona; contexto: propósito y versión).
- Cada dato cifrado lleva un byte de versión: el formato admite cambiar de algoritmo o de clave.
- Quedan en claro en la base: ids, fechas, rol, nombre y correo de la persona; tipo, tamaño y nombre en disco de cada
  adjunto; estado de las aprobaciones; la auditoría (acción, resultado, conteos) y los accesos a secretos (nombre
  lógico, acción y resultado).
- Los adjuntos del formato anterior (`files/<persona>/<id>.bin`, huella SHA-256) se recifran al arrancar la web y en
  cada pasada horaria; mientras tanto se leen en ese formato. Los que ninguna conversación usa se conservan hasta su
  plazo de retención.
- El archivo de la base (SQLite, modo WAL) no va cifrado como un todo: se protege el contenido, no los metadatos.

Reglas a implementar:

| Regla | Por qué |
|---|---|
| Disco del servidor cifrado (volumen completo) | Cubre metadatos, WAL, temporales y perfiles del navegador si alguien se lleva el disco |
| En PostgreSQL, el contenido se sigue cifrando en Linky (columnas `bytea`), no en la base | La clave nunca viaja en consultas ni queda en logs de la base |
| Envoltura de claves: una clave aleatoria por persona, cifrada con la maestra | Permite borrar a una persona destruyendo su clave (también en respaldos) y rotar la maestra sin recifrar todo |
| Copias descifradas de adjuntos solo en memoria o en un temporal que se borra al terminar la herramienta | Hoy quedan en disco (ver Brechas) |

### En tránsito

Hoy:

- Fuera de loopback la web no arranca sin `LINKY_WEB_PUBLIC_URL` en `https` (detrás de un proxy TLS).
- Con `https` se envía HSTS de un año con subdominios; la cookie de sesión siempre es `Secure`.
- En Docker el puerto se publica solo en el loopback del anfitrión.
- En el servidor del área (`compose.servidor.yml`) el proxy acepta TLS 1.2 y 1.3, con la CA interna o el certificado
  del área por archivo; Linky no publica puerto y el tramo sin TLS queda en la red de Docker del mismo anfitrión.
- Azure DevOps (solo acepta organizaciones `https`), Ripor y Google se consultan por `https`.

Reglas a implementar:

| Regla | Por qué |
|---|---|
| Conexión a PostgreSQL con TLS y verificación del certificado (`verify-full`) | La base puede vivir en otro servidor |

### Gestión y rotación de claves

Hoy:

- Clave maestra de 32 bytes: por `LINKY_WEB_MASTER_KEY`, por archivo (`LINKY_WEB_MASTER_KEY_FILE`, secreto de Docker) o,
  en el equipo de la persona, por el llavero del sistema (se crea la primera vez).
- En modo `multi` o con bóveda, la web no arranca sin clave maestra por entorno.
- `docker:init` la crea una sola vez con permisos `0600`, no la imprime y no la reemplaza: cambiarla deja ilegibles
  los datos.
- Las claves derivadas viven solo en la memoria del proceso; la de la bóveda pasa al CLI por variable de entorno.
- No hay rotación implementada.

### Acceso a secretos

Hoy:

- Un solo servicio (`openSecretStore` en `agent/lib/security/secretStore.ts`) guarda y lee los PATs de Azure, las
  cookies de Azure y Ripor y la clave maestra de la web (en el llavero), en el CLI, el MCP y la web.
- Cada lectura, escritura y borrado queda registrado: proceso (`web`, `cli`, `mcp`) y su pid, persona, secreto por
  nombre de una lista fija (`azure.pat`, `azure.web-session`, `ripor.session`, `web.master-key`, `web.vault-key`,
  `ai.api-key`, `database.password`), acción (`read`, `write`, `delete`) y resultado (`ok`, `missing`, `error`).
  También la lectura de la clave del proveedor de IA y de la contraseña de la base al arrancar la web.
- El registro no tiene campo para el valor. Al pasar a la base se descarta cualquier registro con campos de más o con
  un nombre fuera de la lista; PostgreSQL valida lo mismo con `CHECK`.
- En la web va a la tabla `secret_access` (solo crece; la consulta el admin en Personas → Secretos). Cada llamada al
  CLI escribe sus accesos en un archivo propio en `scratch` que se pasa a la base y se borra al terminar.
- Sin la web (CLI y MCP en el equipo de la persona) va a `~/.linky/secrets/access-log.jsonl`; se consulta con
  `npm run linky -- secrets audit`.

Reglas a implementar:

| Clave | Custodia | Rotación |
|---|---|---|
| Clave maestra | Gestor de secretos del servidor; copia fuera de línea, separada de los respaldos de datos; acceso solo del admin | Cada año y ante sospecha de exposición: versión nueva, recifrado por lotes; la anterior se destruye al terminar |
| Clave por persona (con envoltura) | Cifrada con la maestra, en la base | Se reenvuelve al rotar la maestra; se destruye al borrar la cuenta |
| PAT de Azure | Bóveda de la persona | La fija Azure (se recomienda 90 días); Linky avisa antes de que venza |
| Sesiones de Ripor y Google | Bóveda o perfil de la persona | Las fija cada servicio; se borran al desconectar |

### Lo que nunca se guarda

| Dato | Cómo se evita hoy |
|---|---|
| PAT, cookies y sesiones de servicios en claro | Llavero o bóveda cifrada; la bóveda no escribe su clave a disco |
| Clave maestra en la base o en los datos | Solo entorno, archivo de secreto o llavero |
| Contraseñas de la web en claro | En la base solo el hash argon2id |
| Id de sesión, CSRF e invitaciones en claro | En la base solo su hash SHA-256 |
| Secretos en la memoria | Se rechaza lo que parezca un token, una clave privada o una contraseña |
| Cookies, `authorization` y CSRF en los logs | El logger los redacta |
| Trazas y rutas internas en respuestas de error | Solo se devuelve un mensaje corto y conocido |

## Retención

**Propuesta a aprobar por el responsable del área.** La Ley 1581 de 2012 pide tratar los datos personales solo para su
finalidad y con medidas de seguridad (art. 4), y da a la persona el derecho de pedir su supresión (art. 8). El registro
oficial del trabajo vive en Azure DevOps y Ripor; Linky guarda una copia de trabajo y la conserva solo mientras sirve
para registrar o corregir.

| Dato | Hoy | Propuesta | Por qué |
|---|---|---|---|
| Sesión de la web | Vence a los 7 días y tras 12 h sin uso (configurables); se purga cada hora y al cerrar sesión | Igual | Una jornada sin volver a entrar |
| Invitación (enlace para fijar la contraseña) | 72 h, un solo uso; se purga al usarse o al vencer | Igual | Alcanza para activar la cuenta sin dejar enlaces vivos |
| Intentos fallidos de inicio de sesión | Se olvidan tras un día sin fallos; la purga horaria los borra | Igual | Solo sirven para el bloqueo |
| Conversación (con aprobaciones y fragmentos) | Sin plazo; la lista muestra solo las 200 más recientes | 12 meses desde su última actualización | Cubre correcciones de meses anteriores; el registro oficial queda en Azure y Ripor |
| Recuerdos de la memoria | Sin plazo; la persona los borra | Mientras la cuenta exista | Son preferencias de trabajo, no contenido del día; la persona los ve y borra |
| Adjuntos y fotos de evidencia | 12 meses desde la carga; antes si se borra la conversación que los usa; 24 h si ninguna conversación los usa. Se purga al arrancar y cada hora | Igual | La evidencia aprobada ya quedó adjunta en Azure o Ripor |
| Copias descifradas de adjuntos (`scratch/evidence`) | Sin plazo | Se borran al terminar la herramienta; máximo 24 h | Están en claro |
| Preview del día en la web (`scratch/preview-*.json`) | Sin plazo | Se borra al aplicar o rechazar; máximo 7 días | Solo sirve para esa aprobación |
| Previews del CLI (`last-*.json`) | Se reemplazan con el siguiente preview del mismo tipo | Se borran al aplicar; máximo 7 días | Igual |
| Bitácora de Ripor | Crece sin límite | Entradas cerradas: 90 días. Pendientes o inciertas: hasta conciliarlas | Las abiertas bloquean escrituras a ciegas; las cerradas sirven para revisar el mes |
| Control de duplicados y registro de mensajes de Chat | Sin plazo | 90 días | Evita repetir escrituras del mes en curso y del anterior |
| Adjuntos de reuniones (`~/.linky/evidence/<fecha>/`) | Sin plazo | 30 días | Se usan para registrar ese día |
| ZIP de calendario | Se lee en memoria y se borra al terminar | Igual (0 días) | Trae el calendario completo de la persona |
| Perfil del navegador de Linky | Mientras exista la carpeta | Mientras la conexión esté activa; se borra al desconectar o al retirar a la persona | Contiene la sesión de Google |
| Tokens y sesiones de servicios | Hasta desconectar o vencer | Igual | Los fija cada servicio |
| Auditoría (acciones y accesos a secretos) | Sin plazo | 12 meses | Trazabilidad de escrituras y accesos para el cierre anual; no tiene contenido |
| Registro local de accesos a secretos (`~/.linky/secrets/access-log.jsonl`) | Rota a los 512 KB y conserva el anterior | Igual | Sin valores; solo en el equipo de la persona |
| Logs del servidor | En Docker, rotación de 3 archivos de 10 MB | 30 días como máximo | Diagnóstico, sin secretos |
| Respaldos | No hay | 30 días, rotativos | Ver Borrado |

La purga de lo que tenga plazo corre sola en el servidor, como hoy la de sesiones e invitaciones.

## Borrado

### Lo que borra la persona

Hoy:

| Acción | Qué borra | Qué no borra |
|---|---|---|
| Borrar una conversación | La conversación, sus aprobaciones, sus fragmentos de memoria (en cascada) y los adjuntos que solo ella usa | El preview del día en `scratch` |
| Borrar un recuerdo o todos | Los recuerdos de la persona | Los fragmentos (se van con su conversación) |
| Borrar mis datos | Todas las conversaciones (con aprobaciones), toda la memoria (recuerdos y fragmentos, con su texto y vector cifrados), registros y archivos cifrados de adjuntos y su espacio de Linky en el servidor (`users/<id>`: bóveda, perfiles del navegador, previews, bitácora, adjuntos de reuniones y `scratch`); deja los conteos en la auditoría. Nada de las demás personas cambia | Sesiones y cuenta |
| Desconectar Azure | El PAT de esa organización y su registro | El token sigue vivo en Azure hasta que la persona lo revoque |
| Desconectar Ripor | La sesión guardada | La sesión en ripor.co hasta cerrarla allá |
| Desconectar Google | Cierra la sesión en Google desde el perfil | La carpeta del perfil |

En modo `single` la dueña usa su `~/.linky` de siempre (CLI y MCP): "Borrar mis datos" no lo toca ni sus credenciales,
y en disco borra solo lo que guarda la web (`scratch/<id>`).

El borrado en disco no sale de la carpeta de la persona: compara rutas reales y, si encuentra un enlace, quita el enlace
y no su destino (`web/server/files/safeRemove.ts`).

Con escrituras inciertas sin conciliar en Ripor o Azure, "Borrar mis datos" responde 409 y no borra nada hasta conciliarlas
(`ripor reconcile`, `azure task reconcile`; en la web, pidiéndolo en el chat).

Reglas a implementar:

- Borrar una conversación borra su preview del día.
- Desconectar Google o Ripor borra la carpeta del perfil del navegador correspondiente.

### Lo que borra el admin al retirar a alguien

Hoy existe la desactivación (paso 1, en Personas); el borrado de la cuenta no. Regla:

1. **Desactivar** de inmediato: la cuenta no inicia sesión y se borran sus sesiones abiertas y sus enlaces.
2. **Avisar a la persona** que revoque su PAT en Azure DevOps y cierre Ripor y Google en cada servicio; Linky no puede
   revocarlos por ella.
3. **Borrar la cuenta completa** en 15 días hábiles como máximo (el plazo de la Ley 1581 para atender un reclamo,
   art. 15), salvo que el responsable pida conservarla por un motivo documentado.

### Borrado de cuenta completa

Regla a implementar. Borra en una sola operación:

| Dónde | Qué |
|---|---|
| Base | La fila de la persona; en cascada, sus sesiones, invitaciones, conversaciones, adjuntos, aprobaciones y memoria (las tablas ya tienen `ON DELETE CASCADE`) |
| Disco | La carpeta de adjuntos de la persona, `scratch` y `users/<id>/` completo: bóveda, perfiles del navegador, previews, bitácora, adjuntos de reuniones |
| Claves | Su clave por persona (con envoltura), para que lo que quede en respaldos no se pueda leer |
| Auditoría | Se conserva sin datos de la persona: solo el id interno, que ya no se asocia a nadie |

### Cómo se verifica

Regla a implementar:

- Al terminar, Linky cuenta lo que queda de esa persona en cada tabla y carpeta; todo debe dar cero.
- La auditoría registra quién borró, cuándo y los conteos, sin contenido.
- Una prueba automática crea una persona con datos en cada tabla y carpeta, la borra y comprueba que no queda nada.

### Respaldos

Hoy no hay respaldos automáticos (el criterio CA-9 de `ALCANCE.md` los pide). Regla a implementar:

- Respaldo diario de la base y de los adjuntos. El contenido ya va cifrado; el respaldo se cifra otra vez con una clave
  distinta de la maestra.
- La clave maestra se respalda aparte: un respaldo sin ella no se puede leer.
- Se conservan 30 días. Un dato borrado desaparece de los respaldos cuando vence el último que lo tenía, y antes si se
  destruye su clave por persona.
- Al restaurar, se vuelven a aplicar los borrados de cuenta hechos después del respaldo (salen de la auditoría).
- Una restauración de prueba cada trimestre.

## Brechas

Lo que hoy no cumple las reglas de este documento. Cada fila es una Task por crear.

| Brecha | Dónde | Task que la cierra |
|---|---|---|
| `last-preview.json` y `last-ripor-delete-preview.json` se escriben sin permisos `0600` | `agent/lib/cli/main.ts` | Escribir todos los previews con `0600` |
| La bitácora de Ripor se escribe sin permisos `0600` y crece sin límite | `agent/lib/ripor/journal.ts` | Permisos `0600` y purga de entradas cerradas |
| Las copias descifradas de adjuntos quedan en `scratch/evidence` | `web/server/linky/tools.ts` | Borrarlas al terminar la herramienta |
| El preview del día de la web queda en `scratch` | `web/server/linky/tools.ts` | Borrarlo al aplicar o rechazar |
| Las conversaciones más allá de las 200 recientes no se ven ni se borran desde la web | `web/server/store/db.ts` | Paginación y purga por plazo |
| No hay plazos de retención fuera de sesiones, intentos fallidos, invitaciones y adjuntos | `web/server/index.ts` | Purga programada con los plazos aprobados |
| No hay borrado de cuenta | `web/server/store/db.ts`, `web/server/security/admin.ts` | Borrar y verificar según esta regla |
| Las claves por persona se derivan de la maestra: no se destruyen por separado | `web/server/security/crypto.ts` | Envoltura de claves por persona |
| No hay rotación de la clave maestra | `web/server/security/crypto.ts` | Rotación con versión de clave y recifrado por lotes |
| No hay respaldos | Despliegue | Respaldo diario cifrado, retención y prueba de restauración |
| En Windows, Node no aplica los permisos `0600` y `0700`; protege el perfil del usuario del sistema | `agent/`, `web/server/` | Documentarlo en la instalación en el equipo; en Docker (Linux) sí aplican |
