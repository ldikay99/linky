# Modelo de datos

Tablas de la web de Linky: personas, sesiones, conversaciones, memoria, adjuntos, aprobaciones, solicitudes al líder,
mensajes entre personas, automatizaciones, avisos y auditoría. Se
describe el esquema de PostgreSQL (`web/server/store/migrations/postgres/`); las diferencias con SQLite están en
[Diferencias con SQLite](#diferencias-con-sqlite). Lo marcado **pendiente** no está en las migraciones (ver
[DATOS-SENSIBLES.md](DATOS-SENSIBLES.md#pendiente)).

## Principios

| Principio | Cómo se cumple |
|---|---|
| Todo es de una persona | Cada tabla con datos de alguien lleva `user_id uuid NOT NULL` con llave a `users` y `ON DELETE CASCADE`. Borrar la fila de la persona borra todo lo suyo en una operación. |
| Lo confidencial va cifrado por Linky | Columnas `bytea` con AES-256-GCM y la clave de la persona (ver [Cifrado](#cifrado)). La base nunca recibe la clave ni el texto: un volcado, un respaldo o un log de consultas no revelan contenido. |
| Aislamiento también en la base | Row Level Security en las tablas de contenido: cada transacción solo ve y escribe filas de la persona fijada (ver [Aislamiento por persona](#aislamiento-por-persona)). |
| Tiempos sin ambigüedad | `timestamptz` en las tablas de 0001 a 0013 (se guardan en UTC). Las de 0014 (mensajes, automatizaciones y avisos), 0015 (versiones de documentos) y 0017 (Google y hojas) guardan milisegundos desde el epoch en `bigint`, igual que SQLite. La web trabaja en milisegundos y los convierte al leer y escribir. |
| Ids sin significado | `uuid` generados por la web (`randomUUID`). No revelan orden ni cantidad, y son el dato asociado del cifrado. |
| La base valida lo que puede | `CHECK` en roles, tipos, estados, formatos de hash y tamaños; llaves compuestas para que nada cuelgue de un registro de otra persona. |
| Cambios versionados | Migraciones numeradas `NNNN_nombre.sql`, aplicadas al arrancar, cada una en su transacción, con su huella en `schema_migrations`. Ver `web/README.md`. |

## Diagrama

```mermaid
erDiagram
  users ||--o{ sessions : "inicia"
  users ||--o| credentials : "tiene"
  users ||--o{ users : "eligió como líder"
  users ||--o{ conversations : "tiene"
  users ||--o{ files : "sube"
  users ||--o{ approvals : "decide"
  users ||--o{ memories : "recuerda"
  users ||--o| reminder_prefs : "elige"
  users ||--o{ reminders : "tiene días pendientes"
  users ||--o{ leader_requests : "pide o recibe"
  users ||--o{ people_messages : "escribe o recibe"
  users ||--o{ automations : "programa"
  users ||--o{ automation_runs : "tiene historial"
  users ||--o{ notices : "recibe"
  automations ||--o{ automation_runs : "registra"
  users ||--o{ automation_templates : "guarda"
  automation_templates ||--o{ automation_template_shares : "se comparte"
  conversations ||--o{ approvals : "pide"
  conversations ||--o{ memories : "se indexa en"
  memories ||--o{ memory_terms : "sus términos"
  files ||--o{ file_links : "se usa en"
  files ||--o| file_docs : "es versión de un documento"
  conversations ||--o{ file_links : "usa"
  users ||..o{ audit : "deja rastro (sin llave)"
  users ||..o{ secret_access : "sus secretos (sin llave)"
  users ||..o| user_keys : "pendiente: su clave"

  users {
    uuid id PK
    text name
    text email "único sin distinguir mayúsculas"
    text role "owner, admin, lider o usuario"
    uuid chosen_leader_id FK "el líder que la persona eligió"
    boolean leader_confirmed "es de su equipo"
    text azure_account "cuenta en Azure si no es la de Linky"
    text hu_projects "Puedo crear HU por proyecto (JSON)"
    boolean must_change_password
    text permission_mode "normal o total"
    boolean onboarded
    timestamptz created_at
    timestamptz disabled_at
  }
  credentials {
    uuid user_id PK
    text password_hash "argon2id (PHC)"
    timestamptz changed_at
  }
  auth_throttle {
    text key PK "tipo + SHA-256"
    integer failures
    timestamptz last_failure_at
    timestamptz locked_until
  }
  sessions {
    text id_hash PK "SHA-256 del id de sesión"
    uuid user_id FK
    text csrf_hash "SHA-256 del CSRF"
    timestamptz created_at
    timestamptz expires_at
    timestamptz last_seen
  }
  conversations {
    uuid id PK
    uuid user_id FK
    bytea title "cifrado"
    bytea transcript "cifrado"
    bytea history "cifrado"
    timestamptz created_at
    timestamptz updated_at
  }
  files {
    uuid id PK
    uuid user_id FK
    bytea name "cifrado"
    text media_type
    text kind
    bigint size
    text blob "nombre en disco, aleatorio"
    text digest "HMAC de la persona"
    text sha256 "solo formato anterior"
    boolean keep_unlinked
    timestamptz created_at
  }
  file_links {
    uuid file_id FK
    uuid conversation_id FK
    uuid user_id FK
    timestamptz created_at
  }
  file_docs {
    uuid file_id PK,FK
    uuid user_id FK
    uuid root_id "el documento"
    uuid from_id "versión de la que salió"
    integer version
    bytea body "cifrado"
    bigint created_at
  }
  approvals {
    uuid id PK
    uuid user_id FK
    uuid conversation_id FK
    text tool_call_id
    text tool_name
    bytea input "cifrado"
    text status "pending, approved o rejected"
    timestamptz created_at
  }
  memories {
    uuid id PK
    uuid user_id FK
    text kind "fact o chunk"
    uuid conversation_id FK "solo en chunk"
    bytea text "cifrado"
    bytea vector "cifrado"
    integer terms "largo en términos"
    bytea digest "huella HMAC (solo fact)"
    timestamptz created_at
  }
  memory_terms {
    uuid memory_id PK
    bytea term PK "huella HMAC del término"
    uuid user_id FK
    integer tf
  }
  reminder_prefs {
    uuid user_id PK
    boolean enabled
    text hour "HH:MM, hora de Colombia"
    text last_run_day "YYYY-MM-DD"
    timestamptz last_checked_at
  }
  leader_requests {
    uuid id PK
    uuid from_user FK
    uuid to_user FK
    bytea body "cifrado"
    bytea reply "cifrado"
    text status
    timestamptz created_at
    timestamptz resolved_at
  }
  people_messages {
    uuid id PK
    uuid from_user FK
    uuid to_user FK
    bytea body "cifrado, con la clave de quien escribe"
    integer auto "1 si lo escribió el asistente"
    bigint created_at "epoch en ms"
    bigint read_at "epoch en ms"
  }
  automations {
    uuid id PK
    uuid user_id FK
    bytea body "cifrado"
    integer active
    bigint next_run_at "epoch en ms; null si no corre sola"
    bigint created_at
    bigint updated_at
  }
  automation_runs {
    uuid id PK
    uuid user_id FK
    uuid automation_id FK
    text status "corriendo, hecha, espera, nada, fallida, omitida o descartada"
    bytea body "cifrado"
    bigint created_at
    bigint settled_at
  }
  automation_templates {
    uuid id PK
    uuid user_id FK
    bytea body "cifrado"
    bigint created_at
    bigint updated_at
  }
  automation_template_shares {
    uuid id PK
    uuid template_id FK
    uuid from_user FK
    uuid to_user FK
    bytea body "cifrado con la clave de quien comparte"
    bigint created_at
  }
  notices {
    uuid id PK
    uuid user_id FK
    text kind "mensaje, solicitud, recordatorio o automatizacion"
    bytea body "cifrado"
    bigint created_at
    bigint read_at
  }
  reminders {
    uuid id PK
    uuid user_id FK
    text day "YYYY-MM-DD, único con user_id"
    text reasons "ripor, azure o ripor,azure"
    timestamptz created_at
  }
  audit {
    bigint id PK
    uuid user_id "sin llave"
    text action
    text detail
    timestamptz at
  }
  secret_access {
    bigint id PK
    uuid user_id "sin llave"
    text actor
    integer pid
    text secret "nombre lógico, nunca el valor"
    text action
    text result
    text backend
    timestamptz at
  }
  user_keys {
    uuid user_id PK
    integer key_version
    integer master_version
    bytea wrapped_key "cifrada con la maestra"
    timestamptz created_at
  }
```

En PostgreSQL, `approvals`, `memories` y `file_links` llegan a `conversations` por la llave compuesta
`(conversation_id, user_id)`: la base no deja colgar una aprobación, un fragmento o un adjunto de la conversación de
otra persona. `memory_terms` llega igual a `memories` por `(memory_id, user_id)`.

## Tablas

Columnas: **Cifrado** indica que el valor es `bytea` con AES-256-GCM; el resto queda en claro y no tiene contenido
de la persona (ids, fechas, tipos, estados) o es su identidad básica (nombre, correo, rol), como define
`DATOS-SENSIBLES.md`.

### users — personas

| Columna | Tipo | Nulo | Restricciones | Cifrado |
|---|---|---|---|---|
| `id` | `uuid` | no | PK | no |
| `name` | `text` | no | hasta 200 caracteres; vacío permitido (en contenedores el nombre llega al conectar Azure) | no |
| `email` | `text` | sí | hasta 320 caracteres, con `@`; único sin distinguir mayúsculas | no |
| `role` | `text` | no | `owner`, `admin`, `lider` o `usuario` (`CHECK`) | no |
| `chosen_leader_id` | `uuid` | sí | FK `users`, `ON DELETE SET NULL`: el líder que la persona eligió | no |
| `leader_confirmed` | `boolean` | no | El líder confirmó que es de su equipo | no |
| `leader_id`, `team_tag` | `uuid`, `text` | sí | Sin uso | no |
| `azure_account` | `text` | sí | hasta 200 caracteres; la vincula el admin si en Azure usa otro correo | no |
| `hu_projects` | `text` | no | JSON, por defecto `[]`, hasta 20000 caracteres: proyectos con «Puedo crear HU» (organización, proyecto, `activo` o `pendiente`, quién y cuándo) | no |
| `must_change_password` | `boolean` | no | por defecto `false`; con `true` la persona solo puede cambiar su contraseña | no |
| `permission_mode` | `text` | no | `normal` (por defecto) o `total`: cuándo pide permiso antes de escribir | no |
| `onboarded` | `boolean` | no | por defecto `false`; sin uso | no |
| `created_at` | `timestamptz` | no | por defecto `now()` | no |
| `disabled_at` | `timestamptz` | sí | con valor: la cuenta no inicia sesión | no |

Índices: `users_email_unique` (único, `lower(email)` donde hay correo), `users_single_owner` (único: una sola
`owner`) y `users_leader`.

Roles: los de [ROLES-Y-PERMISOS.md](ROLES-Y-PERMISOS.md), uno por cuenta. `owner` es la cuenta de quien instaló Linky (la crea
la herramienta de cuentas). El equipo de un líder son las cuentas con su `chosen_leader_id`; su etiqueta en Azure sale de su nombre.

El correo se guarda en minúsculas. Desactivar (`disabled_at`) también borra sus sesiones.

### credentials — contraseñas

| Columna | Tipo | Nulo | Restricciones | Cifrado |
|---|---|---|---|---|
| `user_id` | `uuid` | no | PK, FK `users`, cascada | no |
| `password_hash` | `text` | no | formato PHC de argon2id (`$argon2id$v=19$m=…,t=…,p=…$sal$hash`), hasta 255 | hash |
| `changed_at` | `timestamptz` | no | | no |

Los parámetros van en el hash: subirlos no invalida lo guardado, y el hash se rehace al siguiente inicio de sesión.

### auth_throttle — intentos fallidos

| Columna | Tipo | Nulo | Restricciones | Cifrado |
|---|---|---|---|---|
| `key` | `text` | no | PK; `cuenta:` o `ip:` más el SHA-256 del correo o de la IP; `par:` (cuenta desde una IP) y `equipo:` (cuenta desde un equipo conocido), más la mitad de cada huella | hash |
| `failures` | `integer` | no | 0 o más; vuelve a 1 tras un día sin fallos | no |
| `last_failure_at` | `timestamptz` | no | | no |
| `locked_until` | `timestamptz` | sí | bloqueado hasta esta hora | no |

Índice: `auth_throttle_last` (purga). La llave por correo existe aunque la cuenta no: el bloqueo no revela si existe.

### known_devices — equipos conocidos

| Columna | Tipo | Nulo | Restricciones | Cifrado |
|---|---|---|---|---|
| `user_id` | `uuid` | no | PK con `id_hash`, FK `users`, cascada | no |
| `id_hash` | `text` | no | SHA-256 de la cookie del equipo | hash |
| `label` | `text` | no | navegador y sistema en palabras, hasta 80 | no |
| `created_at`, `last_seen` | `bigint` | no | milisegundos; se olvida a los 400 días sin uso | no |

### login_attempts — intentos de ingreso

| Columna | Tipo | Nulo | Restricciones | Cifrado |
|---|---|---|---|---|
| `id` | `uuid` | no | PK | no |
| `user_id` | `uuid` | sí | FK `users`, cascada; nulo si el correo no es de una cuenta | no |
| `result` | `text` | no | `entro`, `clave`, `desconocida`, `desactivada` o `bloqueado` | no |
| `ip`, `device` | `text` | no | dirección real, y navegador y sistema en palabras | no |
| `at` | `bigint` | no | milisegundos; se borra a los 90 días, con tope de 50.000 filas | no |

### sessions — sesiones de la web

| Columna | Tipo | Nulo | Restricciones | Cifrado |
|---|---|---|---|---|
| `id_hash` | `text` | no | PK; SHA-256 en hexadecimal (64 caracteres) | hash |
| `user_id` | `uuid` | no | FK `users`, cascada | no |
| `csrf_hash` | `text` | no | SHA-256 en hexadecimal; el CSRF se deriva del id de sesión | hash |
| `created_at` | `timestamptz` | no | | no |
| `expires_at` | `timestamptz` | no | posterior a `created_at` | no |
| `last_seen` | `timestamptz` | no | | no |

Índices: `sessions_user` (cascada al borrar la persona), `sessions_expires` (purga horaria) y `sessions_last_seen`
(cierre por inactividad). El id de la sesión solo existe en la cookie del navegador; un volcado de la tabla no da
acceso.

### conversations — conversaciones

| Columna | Tipo | Nulo | Restricciones | Cifrado |
|---|---|---|---|---|
| `id` | `uuid` | no | PK; `UNIQUE (id, user_id)` como destino de las llaves compuestas | no |
| `user_id` | `uuid` | no | FK `users`, cascada | no |
| `title` | `bytea` | no | 29 bytes o más | sí |
| `transcript` | `bytea` | no | lo que ve la persona (mensajes, tarjetas, herramientas) | sí |
| `history` | `bytea` | no | historial del modelo, resumen, previews y la vista previa de Ripor vigente | sí |
| `created_at` | `timestamptz` | no | | no |
| `updated_at` | `timestamptz` | no | orden de la lista y plazo de retención | no |

Índice: `conversations_user (user_id, updated_at DESC)` para la lista de la persona. `transcript` y `history` usan
`STORAGE EXTERNAL`: lo cifrado no se comprime, así la base no gasta tiempo intentándolo.

### files — adjuntos

El contenido de cada adjunto va cifrado en disco en `files/<carpeta>/<blob>` (clave `files` de la persona); la carpeta
es un HMAC con la clave `files-mac` de la persona y el blob es aleatorio. La tabla guarda los metadatos.

| Columna | Tipo | Nulo | Restricciones | Cifrado |
|---|---|---|---|---|
| `id` | `uuid` | no | PK; `UNIQUE (id, user_id)`; también es el dato asociado del archivo cifrado | no |
| `user_id` | `uuid` | no | FK `users`, cascada | no |
| `name` | `bytea` | no | nombre original | sí |
| `media_type` | `text` | no | tipo real verificado por contenido; hasta 255 | no |
| `kind` | `text` | no | `image`, `pdf`, `word`, `sheet`, `slides`, `text`, `html` (página: `text/html`), `email`, `audio`, `video` o `doc` (OpenDocument, RTF y Apple) | no |
| `size` | `bigint` | no | mayor que 0 | no |
| `blob` | `text` | sí | nombre del archivo en disco: 64 caracteres hexadecimales aleatorios; único | no |
| `digest` | `text` | sí | huella: HMAC-SHA256 del contenido con la clave `files-mac` de la persona | HMAC |
| `sha256` | `text` | sí | huella SHA-256 de un adjunto del formato anterior; se borra al recifrarlo | no |
| `keep_unlinked` | `boolean` | no | por defecto `false`; `true` en un adjunto del formato anterior que ninguna conversación usaba al recifrarlo: se borra solo por plazo | no |
| `created_at` | `timestamptz` | no | plazo de retención | no |

`CHECK files_formato`: formato actual (`blob` y `digest`, sin `sha256`) o anterior (solo `sha256`). Índices:
`files_user (user_id, created_at DESC)` y `files_legacy (user_id) WHERE blob IS NULL` (adjuntos por recifrar).

### file_links — qué conversación usa cada adjunto

| Columna | Tipo | Nulo | Restricciones | Cifrado |
|---|---|---|---|---|
| `file_id` | `uuid` | no | FK compuesta `(file_id, user_id)` a `files`, cascada | no |
| `conversation_id` | `uuid` | no | FK compuesta `(conversation_id, user_id)` a `conversations`, cascada | no |
| `user_id` | `uuid` | no | FK `users`, cascada | no |
| `created_at` | `timestamptz` | no | | no |

PK `(file_id, conversation_id)`; índice `file_links_conversation`. Se crea al enviar un mensaje con adjuntos. Un adjunto
sin enlaces es huérfano: se purga a las 24 h de cargado o al borrar la última conversación que lo usaba.

### file_docs — versiones de los documentos que arma el asistente

| Columna | Tipo | Nulo | Restricciones | Cifrado |
|---|---|---|---|---|
| `file_id` | `uuid` | no | PK; FK compuesta `(file_id, user_id)` a `files`, cascada | no |
| `user_id` | `uuid` | no | | no |
| `root_id` | `uuid` | no | Archivo de la primera versión (sin llave: puede haberse borrado) | no |
| `from_id` | `uuid` | sí | Versión de la que salió; con ella se vuelve atrás | no |
| `version` | `integer` | no | La del nombre del archivo («Informe v2») | no |
| `body` | `bytea` | no | | sí: el contenido con el que se arma, qué cambió y cuántas páginas tiene |
| `created_at` | `bigint` | no | | no |

Índice `file_docs_root (user_id, root_id, version)`. RLS con `solo_la_persona`. Se borra con su archivo.

### approvals — aprobaciones de escrituras

| Columna | Tipo | Nulo | Restricciones | Cifrado |
|---|---|---|---|---|
| `id` | `uuid` | no | PK | no |
| `user_id` | `uuid` | no | FK `users`, cascada | no |
| `conversation_id` | `uuid` | no | FK compuesta `(conversation_id, user_id)` a `conversations`, cascada | no |
| `tool_call_id` | `text` | no | 1 a 200 caracteres | no |
| `tool_name` | `text` | no | 1 a 100 caracteres | no |
| `input` | `bytea` | no | entrada de la herramienta que se aplicará | sí |
| `status` | `text` | no | `pending` (por defecto), `approved` o `rejected` | no |
| `created_at` | `timestamptz` | no | | no |

Índices: `approvals_conversation` (cascada) y `approvals_pending (user_id, conversation_id) WHERE status = 'pending'`.
Una aprobación pasa de `pending` a su estado final con un solo `UPDATE … WHERE status = 'pending'`: dos clics no
aplican dos veces.

### memories — memoria de la persona

| Columna | Tipo | Nulo | Restricciones | Cifrado |
|---|---|---|---|---|
| `id` | `uuid` | no | PK | no |
| `user_id` | `uuid` | no | FK `users`, cascada | no |
| `kind` | `text` | no | `fact` (recuerdo) o `chunk` (fragmento de conversación) | no |
| `conversation_id` | `uuid` | sí | FK compuesta a `conversations`, cascada; nula en `fact` y obligatoria en `chunk` | no |
| `text` | `bytea` | no | | sí |
| `vector` | `bytea` | sí | embedding; nulo si no hay proveedor de embeddings | sí |
| `created_at` | `timestamptz` | no | | no |
| `terms` | `integer` | sí | largo del texto en términos (BM25); nulo: aún sin indexar | no |
| `digest` | `bytea` | sí | 32 bytes; HMAC del recuerdo normalizado, solo en `fact` (detecta duplicados) | huella |

Índices: `memories_user (user_id, kind, created_at DESC)`, `memories_conversation` (cascada), `memories_pending`
(filas sin indexar), `memories_digest` y `memories_recent_vector (user_id, created_at DESC)` (candidatos semánticos).

### memory_terms — índice de términos de la memoria

| Columna | Tipo | Nulo | Restricciones | Cifrado |
|---|---|---|---|---|
| `memory_id` | `uuid` | no | PK con `term`; FK compuesta `(memory_id, user_id)` a `memories`, cascada | no |
| `user_id` | `uuid` | no | | no |
| `term` | `bytea` | no | 16 bytes: HMAC-SHA256 del término con la clave `memory-mac` de la persona | huella |
| `tf` | `integer` | no | veces que aparece el término en la fila, > 0 | no |

Índice: `memory_terms_lookup (user_id, term) INCLUDE (memory_id, tf)`. La búsqueda por palabras ocurre en la base:
BM25 con las huellas de la consulta, filtrado por persona, tipo y conversación, con `LIMIT`/`OFFSET` y un tope de
500 filas; solo las filas que salen se descifran. La base ve qué filas comparten un término y cuántas veces, nunca la
palabra, y la misma palabra de dos personas da huellas distintas. La web indexa al arrancar las filas con `terms`
nulo (idempotente; en PostgreSQL por tandas con `SKIP LOCKED`).

#### Vector: `bytea` cifrado, no pgvector

Se guarda cifrado en `bytea` y la similitud se calcula en la web después de descifrar los candidatos: los mejores
por palabras y los 300 más recientes con vector. Razones:

1. **Un vector revela el contenido.** Con un embedding se puede reconstruir buena parte del texto que lo originó, así
   que es personal confidencial y va cifrado por persona como el texto. pgvector necesita el vector en claro dentro de
   la base para indexarlo y medir distancias: quedaría visible en volcados, respaldos y para quien administre la base.
2. **Los candidatos son pocos.** La búsqueda es siempre dentro de una persona y descifra unos cientos de filas como
   máximo. Compararlas en Node toma milisegundos; un índice aproximado (HNSW o IVFFlat) no aporta a esa escala.
3. **Las palabras ya se buscan en la base.** BM25 corre sobre `memory_terms` (huellas HMAC) y trae los candidatos
   léxicos; la mezcla con el significado (70 % significado, 30 % palabras) se hace en la web.
4. **Un solo modelo para los dos motores.** SQLite y PostgreSQL guardan lo mismo y con el mismo cifrado, sin
   depender de una extensión.

Cuándo revisarlo: si una persona supera unas 50.000 filas de memoria o la búsqueda pasa de 200 ms. La alternativa
entonces requiere una revisión de seguridad propia (por ejemplo, un almacén de vectores aparte con su propio control
de acceso). Mejora posible sin cambiar la decisión: guardar el vector como `Float32` binario antes de cifrarlo (se
guarda como JSON; ocuparía cerca de la mitad). El byte de versión del cifrado permite cambiar el formato sin romper lo
guardado.

### leader_requests — solicitudes al líder

| Columna | Tipo | Nulo | Restricción y uso | Cifrado |
|---|---|---|---|---|
| `id` | `uuid` | no | PK | no |
| `from_user` | `uuid` | no | FK `users`, cascada: quien pide | no |
| `to_user` | `uuid` | no | FK `users`, cascada: quien recibe; distinta de `from_user` | no |
| `body` | `bytea` | no | Texto e ids de Azure, con la clave de quien pide | sí |
| `reply` | `bytea` | sí | Respuesta, con la clave de quien pide | sí |
| `status` | `text` | no | `pendiente`, `hecha`, `rechazada` o `retirada` | no |
| `created_at`, `resolved_at` | `timestamptz` | no, sí | | no |

La ven solo las dos personas (RLS por `from_user` y `to_user`). «Borrar mis datos» quita las que la persona envió.
Cada solicitud también se guarda como mensaje en `people_messages` (con el id de la solicitud dentro de su cuerpo
cifrado): en la interfaz, el estado de la solicitud se lee de esta tabla.

### people_messages — mensajes entre personas

Mensajes uno a uno entre personas de la misma instalación (modo `multi`). Los ven solo quien escribe y quien recibe.

| Columna | Tipo | Nulo | Restricción y uso | Cifrado |
|---|---|---|---|---|
| `id` | `uuid` | no | PK | no |
| `from_user` | `uuid` | no | FK `users`, cascada: quien escribe; distinta de `to_user` | no |
| `to_user` | `uuid` | no | FK `users`, cascada: quien recibe | no |
| `body` | `bytea` | no | Texto, ids de HU y Tasks y, si es solicitud, el id de la solicitud; con la clave de quien escribe | sí |
| `auto` | `integer` | no | `0` o `1`; `1` si lo escribió el asistente en nombre de la persona | no |
| `created_at`, `read_at` | `bigint` | no, sí | Epoch en ms; `read_at` vacío mientras no se lea | no |

Índices `people_messages_to (to_user, from_user, created_at)` y `people_messages_from (from_user, to_user, created_at)`.
Sin tope: la conversación se pide de 50 en 50. RLS con la política `solo_las_dos_personas` (ver
[Aislamiento por persona](#aislamiento-por-persona)). «Borrar mis datos» quita los mensajes que la persona escribió; los
que recibió los escribió otra persona, cifrados con su clave, y se quedan.

### automations — automatizaciones

Lo que la persona programó: cuándo corre y qué hace. Un registro por automatización.

| Columna | Tipo | Nulo | Restricción y uso | Cifrado |
|---|---|---|---|---|
| `id` | `uuid` | no | PK | no |
| `user_id` | `uuid` | no | FK `users`, cascada | no |
| `body` | `bytea` | no | Nombre, cuándo, qué hacer, vigencia, las HU y Tasks elegidas tal como estaban al guardarla y, en las de «cuando cambie de estado», la fase de cada una la última vez que se miró | sí |
| `active` | `integer` | no | `0` o `1`; por defecto `1` | no |
| `next_run_at` | `bigint` | sí | Epoch en ms de la próxima vez; nulo si no corre a una hora (pausada, solicitudes, cambio de estado o sin fechas futuras) | no |
| `created_at`, `updated_at` | `bigint` | no | Epoch en ms | no |

Índice `automations_next (user_id, active, next_run_at)`. El reloj toma cada vez con un `UPDATE` que solo cambia
`next_run_at` si todavía tiene el valor que leyó: dos procesos no corren la misma vez. RLS con `solo_la_persona`.
Tope: 60 automatizaciones por persona.

### automation_runs — ejecuciones de automatizaciones

Historial de cada vez que corrió (o pidió permiso) una automatización.

| Columna | Tipo | Nulo | Restricción y uso | Cifrado |
|---|---|---|---|---|
| `id` | `uuid` | no | PK | no |
| `user_id` | `uuid` | no | FK `users`, cascada | no |
| `automation_id` | `uuid` | no | FK `automations`, cascada | no |
| `status` | `text` | no | `corriendo`, `hecha`, `espera`, `nada`, `fallida`, `omitida` o `descartada` | no |
| `body` | `bytea` | no | Qué pasó, el motivo del permiso, la conversación del asistente, la persona de una solicitud, cuántas veces se recordó y, si espera permiso, lo que se permite: el archivo de la vista previa de Azure y su huella, la vista previa de la hoja y su huella, o los permisos que dejó el pedido en su chat | sí |
| `created_at`, `settled_at` | `bigint` | no, sí | Epoch en ms; `settled_at` vacío mientras corre o espera | no |

Índice `automation_runs_of (user_id, automation_id, created_at)`. RLS con `solo_la_persona`.
Tope: se conservan las 60 ejecuciones más recientes de cada automatización. Las que están `corriendo` o `espera` no se
borran al pasar de 60.

### automation_templates — plantillas de automatización

Las plantillas propias de cada persona (las de fábrica son datos del servidor, no están aquí).

| Columna | Tipo | Nulo | Restricción y uso | Cifrado |
|---|---|---|---|---|
| `id` | `uuid` | no | PK | no |
| `user_id` | `uuid` | no | FK `users`, cascada | no |
| `body` | `bytea` | no | Nombre, descripción, ícono, la automatización que crea y si está compartida con su equipo | sí |
| `created_at`, `updated_at` | `bigint` | no | Epoch en ms | no |

Índice `automation_templates_of (user_id, created_at)`. RLS con `solo_la_persona`. Tope: 60 por persona.

### automation_template_shares — plantillas compartidas

Una copia por persona del equipo de cada plantilla que un líder (o admin) comparte.

| Columna | Tipo | Nulo | Restricción y uso | Cifrado |
|---|---|---|---|---|
| `id` | `uuid` | no | PK | no |
| `template_id` | `uuid` | no | FK `automation_templates`, cascada | no |
| `from_user`, `to_user` | `uuid` | no | FK `users`, cascada; distintos | no |
| `body` | `bytea` | no | La plantilla como la ve el equipo, con la clave de quien comparte | sí |
| `created_at` | `bigint` | no | Epoch en ms | no |

Índices `automation_template_shares_to (to_user, created_at)` y `automation_template_shares_from (from_user, template_id)`.
RLS: la ven las dos personas; solo quien comparte la crea, la cambia o la quita.

### notices — avisos

Lo que Linky le avisa a la persona (mensaje nuevo, solicitud, recordatorio, resultado de una automatización).

| Columna | Tipo | Nulo | Restricción y uso | Cifrado |
|---|---|---|---|---|
| `id` | `uuid` | no | PK | no |
| `user_id` | `uuid` | no | FK `users`, cascada | no |
| `kind` | `text` | no | `mensaje`, `solicitud`, `recordatorio` o `automatizacion` | no |
| `body` | `bytea` | no | Título, texto, a dónde lleva el aviso al tocarlo y, si algo espera permiso, la ejecución que se permite desde él | sí |
| `created_at`, `read_at` | `bigint` | no, sí | Epoch en ms; `read_at` vacío mientras no se lea | no |

Índice `notices_of (user_id, created_at)`. RLS con `solo_la_persona`. Tope: 200 avisos por persona; al guardar uno
nuevo se borran los más antiguos. Los avisos de mensajes nuevos no se guardan: solo llegan en vivo, y el mensaje queda
sin leer en Mensajes.

### reminder_prefs y reminders — recordatorios del registro diario

Preferencias de la persona y un recordatorio por día pendiente. Solo fechas y motivos (nunca el contenido de sus
registros), por eso van sin cifrar. Sin fila en `reminder_prefs` rigen los valores por defecto: activados, 18:00.

| Columna | Tipo | Nulo | Restricciones | Cifrado |
|---|---|---|---|---|
| `reminder_prefs.user_id` | `uuid` | no | PK, FK `users`, cascada | no |
| `reminder_prefs.enabled` | `boolean` | no | por defecto `true` | no |
| `reminder_prefs.hour` | `text` | no | `HH:MM` (por defecto `18:00`), hora de Colombia | no |
| `reminder_prefs.last_run_day` | `text` | sí | `YYYY-MM-DD` del último día en que la revisión programada terminó sin fallas | no |
| `reminder_prefs.last_checked_at` | `timestamptz` | sí | última revisión | no |
| `reminders.id` | `uuid` | no | PK | no |
| `reminders.user_id` | `uuid` | no | FK `users`, cascada; `UNIQUE (user_id, day)`: un recordatorio por persona y día | no |
| `reminders.day` | `text` | no | `YYYY-MM-DD` | no |
| `reminders.reasons` | `text` | no | `ripor`, `azure` o `ripor,azure` | no |
| `reminders.created_at` | `timestamptz` | no | | no |

Un recordatorio se borra cuando el día queda completo (la revisión siguiente ya no lo trae) y al apagar los recordatorios.

### audit — auditoría

| Columna | Tipo | Nulo | Restricciones | Cifrado |
|---|---|---|---|---|
| `id` | `bigint` | no | PK, `GENERATED ALWAYS AS IDENTITY` | no |
| `user_id` | `uuid` | sí | **sin** llave a `users`: sobrevive al borrado de la cuenta con un id que ya no se asocia a nadie | no |
| `action` | `text` | no | 1 a 100 caracteres (`approval.approved`, `connector.azure.connect`, …) | no |
| `detail` | `text` | sí | hasta 500 caracteres: resultado y conteos, nunca contenido ni secretos | no |
| `at` | `timestamptz` | no | | no |

Índices: `audit_at` y `audit_user (user_id, at DESC) WHERE user_id IS NOT NULL` (consulta del admin). El disparador
`audit_no_update` (función `audit_append_only()`) impide modificar filas; borrar queda permitido para la purga por
plazo (pendiente). El registro de uso del asistente son las filas `uso.bloqueado` y `uso.sin_revisar`, con `<categoría> · <dónde>` en
`detail`.

### secret_access — accesos a secretos

Un registro por cada lectura, escritura o borrado de un secreto (ver `agent/lib/security/secretAudit.ts`); los trozos
de una sesión cuentan como un solo acceso y la prueba del llavero de `doctor` no se registra. No hay columna para el
valor.

| Columna | Tipo | Nulo | Restricciones | Cifrado |
|---|---|---|---|---|
| `id` | `bigint` | no | PK, `GENERATED ALWAYS AS IDENTITY` | no |
| `user_id` | `uuid` | sí | persona dueña del secreto; null en los del equipo (clave maestra, clave de la IA, contraseña de la base). **Sin** llave a `users` | no |
| `actor` | `text` | no | `web`, `cli` o `mcp`: proceso que accedió | no |
| `pid` | `integer` | sí | id del proceso | no |
| `secret` | `text` | no | nombre de una lista fija (`azure.pat`, `azure.web-session`, `ripor.session`, `google.calendar-ical`, `google.account`, `web.master-key`, `web.vault-key`, `ai.api-key`, `database.password`, `other`) con ámbito opcional (`azure.pat:<organización>`) | no |
| `action` | `text` | no | `read`, `write` o `delete` | no |
| `result` | `text` | no | `ok`, `missing` o `error` | no |
| `backend` | `text` | no | formato `^[a-z]{1,20}$`; el código usa `keyring`, `vault`, `env`, `file`, `session` y `derived` | no |
| `at` | `timestamptz` | no | | no |

Índices: `secret_access_at` y `secret_access_user (user_id, at DESC) WHERE user_id IS NOT NULL`. El disparador
`secret_access_no_update` (misma función que `audit`) impide modificar filas.

### user_keys — clave de cada persona (pendiente)

Permite destruir la clave de una persona por separado y rotar la clave maestra sin recifrar todo.

| Columna | Tipo | Nulo | Restricciones |
|---|---|---|---|
| `user_id` | `uuid` | no | PK, FK `users`, cascada |
| `key_version` | `integer` | no | versión de la clave de la persona |
| `master_version` | `integer` | no | versión de la clave maestra que la envuelve |
| `wrapped_key` | `bytea` | no | clave aleatoria de 32 bytes cifrada con la maestra (AES-256-GCM, dato asociado: id y versiones) |
| `created_at` | `timestamptz` | no | |

- La web desenvuelve la clave al primer uso y de ella deriva los propósitos (`data`, `files`, `files-mac`, `vault`)
  con HKDF, como ya lo hace desde la maestra.
- Borrar la cuenta borra esta fila: lo que quede de esa persona en respaldos ya no se puede leer.
- Rotar la maestra es reenvolver estas filas (una por persona), no recifrar todo el contenido.
- Sin Row Level Security: la web la lee antes de fijar a la persona y su valor no sirve sin la maestra.

### schema_migrations — control de versiones

| Columna | Tipo | Restricciones |
|---|---|---|
| `version` | `integer` | PK |
| `name` | `text` | nombre del archivo sin número |
| `checksum` | `text` | SHA-256 del archivo (saltos de línea normalizados) |
| `applied_at` | `timestamptz` | por defecto `now()` |

La crea la web antes de migrar. Aplicar una migración y registrarla ocurre en la misma transacción.

## Cifrado

Todo valor cifrado tiene el formato `versión (1 byte) | IV (12) | etiqueta GCM (16) | contenido`, por eso las
columnas exigen 29 bytes o más. La clave es la de propósito `data` de la persona (HKDF-SHA256 de la maestra con el id
de la persona como sal y `linky-web/<propósito>/v1` como contexto). El dato asociado (AAD) nombra la columna y el id de la fila:
un valor copiado a otra fila, columna o persona no se descifra.

| Tabla.columna | Dato asociado | Qué contiene |
|---|---|---|
| `conversations.title` | `conv-title:<id>` | Título |
| `conversations.transcript` | `conv-transcript:<id>` | JSON de los mensajes que ve la persona |
| `conversations.history` | `conv-history:<id>` | JSON del historial del modelo, resumen, previews y la vista previa de Ripor vigente |
| `files.name` | `file-name:<id>` | Nombre original del adjunto |
| `file_docs.body` | `file-doc:<id del archivo>` | JSON con el contenido de un documento del asistente y lo que cambió |
| `approvals.input` | `approval:<id>` | JSON de la entrada de la herramienta |
| `memories.text` | `mem:<id>` | Texto del recuerdo o fragmento |
| `memories.vector` | `mem-vec:<id>` | JSON del embedding |
| `memory_terms.term`, `memories.digest` | (HMAC, clave `memory-mac`) | Huella de un término o del recuerdo normalizado |
| (disco) `files/<carpeta>/<blob>` | `file-blob:<id>` | Contenido del adjunto (clave `files`) |
| `leader_requests.body`, `leader_requests.reply` | `leader-request:<id>`, `leader-request-reply:<id>` | Texto e ids de la solicitud y su respuesta; clave de quien la pide (`from_user`) |
| `people_messages.body` | `people-message:<id>` | Texto, ids y solicitud del mensaje; clave de **quien lo escribe** (`from_user`) |
| `automations.body` | `automation:<id>` | Automatización completa, con las HU y Tasks elegidas como estaban al guardarla |
| `automation_runs.body` | `automation-run:<id>` | Resultado, motivo, conversación, persona y la vista previa que espera permiso |
| `notices.body` | `notice:<id>` | Título, texto y enlace del aviso |
| `google_bridges.body` | `google-bridge:<persona>` | Cuenta de Google, versión del puente y servicios sin permiso |
| `google_data.body` | `google-data:<tipo>:<día>` | Eventos o correos (asunto, personas, hora) de un día |
| `google_tasks.body`, `google_tasks.result` | `google-task:<id>`, `google-task-result:<id>` | Lectura o cambio de una hoja, con antes y después, y su resultado |
| `sheets.body` | `sheet:<id>` | Archivo, título, pestañas y encabezados de una hoja vinculada |
| `sheet_shares.body` | `sheet-share:<id>` | Pestaña y filas que se comparten; clave de quien comparte (`from_user`) |
| `chat_spaces.body` | `chat-space:<persona>` | Enlace y nombre del espacio de Google Chat |

Las columnas de mensajes, automatizaciones, ejecuciones y avisos usan la clave de propósito `data` de la persona dueña
de la fila (en un mensaje, quien lo escribe); el id de la fila es el dato asociado.

El cifrado ocurre en la web (`web/server/store/sealed.ts`), igual para SQLite y PostgreSQL. Por eso los datos se
pueden copiar de un motor al otro sin descifrarlos.

## Aislamiento por persona

Las tablas `conversations`, `files`, `file_links`, `approvals`, `memories`, `memory_terms`, `reminder_prefs`, `reminders`, `automations`, `automation_runs`, `notices`, `connect_codes`, `google_bridges`, `google_data`, `google_tasks`, `sheets` y `chat_spaces` tienen Row Level Security con `FORCE` (aplica también al
dueño de las tablas) y la política `solo_la_persona`:

```sql
USING (user_id = linky_current_user()) WITH CHECK (user_id = linky_current_user())
```

`people_messages` (migración 0014) y `leader_requests` (0013) usan la política `solo_las_dos_personas`:
`USING (linky_current_user() IN (from_user, to_user))`, así que lo ven quien escribe y quien recibe, y nadie más. `sheet_shares` (0017) la ven las dos personas, pero solo quien comparte la crea, la
cambia o la quita. `platform_settings` (0017) guarda ajustes del admin (la dirección del puente de Google y los topes de uso, `uso.topes`) y el testigo de la clave maestra (`clave-testigo`: un valor fijo cifrado con ella, para comprobarla al arrancar), sin datos de personas ni secretos, y no tiene RLS.

`linky_current_user()` lee `linky.user_id` de la transacción. La web abre cada operación de una persona con
`BEGIN` y `set_config('linky.user_id', <id>, true)` (solo dura esa transacción, así un cliente del pool no hereda a
otra persona). Sin persona fijada no se ve ni se escribe ninguna fila.

Por qué vale la pena: CA-7 pide que cada persona solo vea lo suyo. La web ya filtra por `user_id` en cada consulta;
RLS es la segunda barrera para el día en que una consulta nueva olvide el filtro. El costo es una transacción corta
por operación.

Por qué no en las demás tablas: `users`, `credentials`, `auth_throttle`, `known_devices`, `login_attempts` y `sessions` se consultan antes de
saber quién es la persona (para autenticarla) y no tienen contenido; `audit` y `secret_access` las consulta el admin
y no tienen contenido.

Condiciones para que sirva:

- La web se conecta con un rol sin superusuario ni `BYPASSRLS`; si no, lo avisa al arrancar. En Docker es el rol
  `linky`; `linky_admin` queda solo para mantenimiento.
- RLS protege de errores de la aplicación, no de quien controla el rol dueño (podría desactivarla). Pendiente para
  el servidor del área: un rol dueño que solo migra y un rol de la aplicación con permisos de lectura y escritura,
  sin `ALTER`.

## Retención y borrado

Apoyo del modelo para las reglas de [retención](DATOS-SENSIBLES.md#retención). Corren la purga horaria de sesiones
e intentos fallidos y la de adjuntos; las demás purgas son pendientes.

| Regla | Apoyo en el modelo |
|---|---|
| Sesión: 7 días y cierre tras 12 h sin uso | `sessions.expires_at` y `last_seen` (índices) |
| Intentos fallidos: un día sin fallos | `auth_throttle.last_failure_at` (índice) |
| Conversación: 12 meses desde su última actualización | `conversations.updated_at` (índice con `user_id`); sus aprobaciones y fragmentos se van en cascada |
| Adjuntos: 12 meses desde la carga; con la conversación que los usa; 24 h si ninguna los usa | `files.created_at` (índice con `user_id`) y `file_links` (cascada al borrar la conversación) |
| Auditoría: 12 meses | `audit.at` y `secret_access.at` (índices) |
| Borrado de cuenta completa | `DELETE FROM users` borra en cascada sesiones, contraseña, conversaciones, adjuntos y sus enlaces, aprobaciones y memoria con su índice; la auditoría queda con el id suelto. Pendiente: la ruta que lo hace y el borrado de su fila de `user_keys` |
| Verificación del borrado | Contar por `user_id` en cada tabla. `web/tests/store.test.ts` lo hace en PostgreSQL con 9 tablas; `reminders` y `reminder_prefs` se borran con "Borrar mis datos", igual que las solicitudes y los mensajes que la persona envió (`from_user`), y sus `automations`, `automation_runs`, `notices` y tablas de 0017 (`audit` conserva su registro) |

## Diferencias con SQLite

Mismo modelo y mismo cifrado; cambian los tipos y lo que la base valida.

| Aspecto | SQLite (equipo de una persona) | PostgreSQL (servidor del área) |
|---|---|---|
| Ids | `TEXT` | `uuid` (la web devuelve "no existe" ante un id que no es UUID, sin consultar) |
| Tiempos | `INTEGER` en milisegundos | `timestamptz`; en 0014 y 0015, `bigint` en milisegundos (igual que SQLite) |
| `users.onboarded` | `INTEGER` 0 o 1 | `boolean` |
| Contenido cifrado | `BLOB` | `bytea`, con longitud mínima y `STORAGE EXTERNAL` en lo grande |
| Auditoría | `INTEGER AUTOINCREMENT`; `audit` se puede modificar, `secret_access` no (disparador) | `bigint` identity; un disparador impide modificarlas |
| Validaciones | `NOT NULL`, llaves, formato de `files` y `blob` único (0003), correo único (0004), `CHECK` de `secret_access` (0005) | `CHECK` de rol, tipo, estado, formato de hashes (contraseña, CSRF, intentos), tamaños y regla recuerdo/fragmento; correo único; una sola dueña |
| Llaves a la conversación | Simples (`file_links.file_id` sí es compuesta a `files`) | Compuestas `(conversation_id, user_id)`: misma persona |
| Índices `audit_user` y `secret_access_user` | No existen | Parciales, donde hay `user_id` |
| Aislamiento | No aplica (una persona por archivo) | Row Level Security en las tablas de contenido, recordatorios, mensajes, automatizaciones y avisos |
| Migración 0001 | `CREATE TABLE IF NOT EXISTS`: reconoce las bases creadas antes de las migraciones | `CREATE TABLE`: no hay bases anteriores |
| Migración 0002 | Agrega índices de cascada, aprobaciones pendientes y purga | Sin cambios (ya están en 0001); existe para que la versión signifique lo mismo en los dos |
| Migración 0003 | Reconstruye `files` (SQLite no cambia restricciones con `ALTER TABLE`) con `blob`, `digest` y `sha256` opcional; crea `file_links` | `ALTER TABLE files`; crea `file_links` con RLS |
| Migración 0004 | `disabled_at`, correo único, `credentials`, `auth_throttle`, `csrf_hash` e índice por `last_seen`; cierra las sesiones abiertas | Lo mismo, con `CHECK` de formato |
| Migración 0005 | `secret_access` con `CHECK` de actor, `pid`, acción, resultado y largo del nombre y del almacén | Lo mismo, con el nombre validado contra la lista fija y el formato del almacén |
| Migración 0006 | `memories.terms` y `digest`; `memory_terms` con llave simple a `memories` | Lo mismo, con `CHECK` de tamaños, llave compuesta y RLS |
| Migración 0007 | Sin cambios (el nombre del secreto solo se valida por largo) | `google.calendar-ical` en la lista fija de `secret_access.secret` |
| Migración 0008 | `reminder_prefs` y `reminders` con `CHECK` de hora, día y motivos | Lo mismo, con expresiones regulares y RLS |
| Migración 0009 | `area_role`, `leader_id`, `team_tag` y `must_change_password` (`INTEGER` 0 o 1) en `users`; borra `invites` | Lo mismo, con `CHECK` de que `leader_id` no sea la propia cuenta |
| Migración 0012 | Un solo `role` con `CHECK` (reemplaza a `area_role`, que se borra) | Lo mismo |
| Migración 0013 | `leader_requests`; la visibilidad la aplica cada consulta | `leader_requests` con su política `solo_las_dos_personas` |
| Migración 0014 | `people_messages`, `automations`, `automation_runs` y `notices` con cuerpo cifrado, índices por persona y `CHECK` de estado y tipo de aviso; la visibilidad la aplica cada consulta | Lo mismo, con `bigint` para los tiempos y RLS: `people_messages` con `solo_las_dos_personas`, las demás con `solo_la_persona` |
| Migración 0016 | `known_devices`, `login_attempts` y avisos de clase `cuenta` (rehace `notices`) | Lo mismo; amplía los `CHECK` de `auth_throttle.key` y `notices.kind` |
| Migración 0015 | `file_docs` con cuerpo cifrado y llave compuesta a `files` | Lo mismo, con RLS, y los tipos de adjunto que faltaban en el `CHECK` de `files.kind` |
| Migración 0017 | `connect_codes`, `google_bridges`, `google_data`, `google_tasks`, `sheets`, `sheet_shares`, `chat_spaces` y `platform_settings`; la visibilidad la aplica cada consulta | Lo mismo, con `bigint` para los tiempos y RLS; `google.account` y `google.chat-webhook` en la lista fija de `secret_access.secret` |
| Migración 0018 | Sin cambios | `github.token` en la lista fija de `secret_access.secret` |
| Migración 0019 | `ai_connections` (varias conexiones de IA por proveedor, con nombre y orden) reemplaza a `ai_providers`, y `ai_usage` suma `connection` a su llave | Lo mismo, con `bigint`, `jsonb` y `timestamptz`; la llave de cada proveedor pasa tal cual como su primera conexión |
| Migración 0020 | `automation_templates` y `automation_template_shares` con cuerpo cifrado; la visibilidad la aplica cada consulta | Lo mismo, con `bigint` y RLS: `solo_la_persona` en las plantillas; en las compartidas, las ven quien comparte y quien recibe, y solo quien comparte escribe |
| Migración 0021 | Sin cambios (la clase de un adjunto no tiene `CHECK`) | `html` en el `CHECK` de `files.kind` |
| Migración 0023 | `azure_account` en `users` | Lo mismo |
| Migración 0024 | Sin cambios de tablas: `modelo` pasa a 3 al reescribir cada automatización y plantilla con su grafo | Lo mismo |
| Migración 0025 | `hu_projects` en `users` | Lo mismo |
| Migración 0026 | `chosen_leader_id` y `leader_confirmed` en `users` | Lo mismo |
| Migración 0027 | `cached_tokens` en `ai_usage` | Lo mismo |
| Concurrencia | Un proceso, una conexión, modo WAL | Pool de conexiones; candado de la base al migrar |
| Transporte | Archivo local | TLS con `verify-full` fuera de loopback, salvo `LINKY_WEB_DATABASE_ALLOW_PLAINTEXT=1` |
| `schema_migrations.applied_at` | `INTEGER` en milisegundos | `timestamptz`, por defecto `now()` |

## Migraciones pendientes

Cada una va en las dos carpetas (`sqlite` y `postgres`) con el mismo número.

| Cambio | Para qué |
|---|---|
| Tabla `user_keys` y versión de clave en lo cifrado | Claves por persona derivadas de la maestra; sin rotación |
| Borrado de cuenta completa | No hay borrado de cuenta |
| Roles separados para migrar y para operar | RLS no protege del rol dueño |
