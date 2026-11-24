# Linky web

Interfaz web de Linky: un chat con sus herramientas, conectores cifrados, evidencias adjuntas con visor y
dictado por voz. Convive con el CLI y el servidor MCP: usa los mismos comandos y las mismas reglas.

## Arquitectura

| Capa | Decisión | Por qué |
| --- | --- | --- |
| Acceso | `single`: directo en el equipo de la persona (solo loopback, Host validado). `multi`: correo y contraseña (argon2id), roles admin y miembro. Cookie segura y CSRF en los dos | Ver [Cuentas y acceso](#cuentas-y-acceso-modo-multi). |
| Servidor | Node 26 + TypeScript + Fastify 5 | Mismo lenguaje que el CLI (reutiliza sus 30+ herramientas), tipado de punta a punta, rendimiento y un ecosistema de seguridad maduro (helmet, rate-limit). |
| IA | AI SDK (`ai`) con proveedores oficiales | Un solo código para OpenAI, Claude, Gemini, Vertex, Mistral y DeepSeek; se cambia con variables de entorno. |
| Datos | Interfaz `Store` con dos motores: SQLite (`node:sqlite`, por defecto) y PostgreSQL 18 (`pg`, con `DATABASE_URL`) | SQLite: sin servicios extra para una persona. PostgreSQL: servidor del área, con aislamiento por persona (Row Level Security). Mismas rutas, mismo cifrado y migraciones versionadas en los dos. Modelo en [docs/MODELO-DE-DATOS.md](../docs/MODELO-DE-DATOS.md). |
| Cifrado | AES-256-GCM, clave por persona y propósito (HKDF) | Conversaciones, títulos, adjuntos y aprobaciones cifrados; el id del registro va como AAD. |
| Secretos de Linky | Un solo servicio (`agent/lib/security/secretStore.ts`): llavero del sistema o bóveda cifrada (`LINKY_VAULT_KEY`), con auditoría de cada acceso | En el equipo, el llavero de siempre; en servidores y Docker, una bóveda por persona. Tokens de Azure, sesiones de Ripor y de Azure y la clave maestra pasan por él. |
| Cliente | React 19 + Vite, CSS propio | Sin framework de estilos: paleta, tipografía (Inter, JetBrains Mono), iconos y scrollbars propios; no depende del tema del sistema. |
| Python | Fuera del núcleo | Puede sumarse como servicio aparte donde aporte (p. ej. procesamiento de documentos), nunca como backend. |

Diagramas de componentes, del flujo de escritura y de una petición: [docs/ARQUITECTURA.md](../docs/ARQUITECTURA.md).

Toda escritura (Azure, Ripor, Google Chat) pasa por preview y una tarjeta de **Aprobar / Rechazar**. El modelo
no puede aprobar: la herramienta de aplicar no se ejecuta sola y el servidor exige que el snapshot coincida con
el preview que la persona vio.

| Escritura | Preview | Tarjeta |
| --- | --- | --- |
| Task nueva bajo una HU, o estado, horas y evidencias de una Task | `azure_task_preview` | Registrar la Task en Azure |
| Horas por Task | `azure_hours` | Registrar horas en Azure |
| Plan del día (varias HU y Tasks) | `azure_day_preview` | Crear y actualizar en Azure |
| Papelera de Azure | `azure_delete` | Enviar a la papelera de Azure |
| Reporte de Ripor | `ripor_preview`, `ripor_delete_preview` | Registrar en Ripor |
| Mensaje de Google Chat | `chat_draft` | Enviar mensaje a Google Chat |

Las fotos de evidencia de una Task salen de los adjuntos de la conversación (`attachment_path`); una ruta fuera de
ellos se rechaza. Se suben como adjunto de Azure y quedan visibles en la descripción.

## Contexto y memoria

- **Conversación:** el historial completo se guarda cifrado. Al modelo se envía lo reciente dentro de un presupuesto;
  lo anterior viaja como un resumen que se actualiza solo. Nada se pierde.
- **Memoria de la persona (entre chats):** el asistente guarda lo estable sobre cómo trabaja (etiquetas, a quién
  mencionar, formatos) y lo sigue en cada conversación. La persona la ve, agrega y borra en *Memoria*.
- **Conversaciones anteriores:** cada turno se indexa en fragmentos para que el asistente encuentre "lo que hicimos
  con PQRD". Búsqueda por significado si hay embeddings; si no, por palabras (sin enviar nada a terceros).
- Texto y vectores van cifrados; la memoria rechaza cualquier cosa que parezca una clave o un token.

## Usarla en tu equipo

```bash
npm ci && npm run web:install   # una vez
npm run web                     # compila y abre http://127.0.0.1:4780 (se entra directo)
npm run web:dev                 # desarrollo con recarga
npm run web:test                # pruebas
```

En modo `single` (por defecto) la web usa tu Linky de siempre: lo que ya conectaste en el CLI aparece conectado.

## Docker

```bash
npm run docker:up     # crea la clave maestra y las contraseñas en .secrets/ (fuera de git) y levanta el contenedor
```

Proveedor de IA: `LINKY_AI_PROVIDER` (y `LINKY_AI_MODEL` si se quiere otro modelo) en un `.env` junto a
`docker-compose.yml`, y su clave en `.secrets/ai.key`. Por ejemplo, Gemini con clave de Google AI Studio:
`LINKY_AI_PROVIDER=google`. Luego `npm run docker:up`.

Queda en `http://localhost:4780` y se entra directo, publicado solo en el loopback del anfitrión. El contenedor corre sin root,
con sistema de archivos de solo lectura, sin capacidades, y guarda todo en el volumen `linky-data` (cifrado).
Para que la use el área, el despliegue es el de [Servidor del área](#servidor-del-área).

En el contenedor no hay pantalla para la ventana de inicio de sesión (`LINKY_WEB_INTERACTIVE_LOGIN=0`): Google y
Ripor no se conectan ahí. Azure (token) funciona completo.

## Servidor del área

`compose.servidor.yml` (proyecto `linky-servidor`) levanta Linky para el área de Datos: modo `multi`, PostgreSQL y un
proxy TLS publicado solo en la IP de la red interna. Diagrama en
[docs/ARQUITECTURA.md](../docs/ARQUITECTURA.md#despliegue-en-el-servidor-del-área).

| Servicio | Qué hace |
| --- | --- |
| `proxy` | Caddy 2.11.9 compilado con Go 1.27.4 y módulos con sus correcciones de seguridad (`web/docker/caddy/`), sobre la imagen oficial fijada por digest, sin root. Publica HTTPS (`LINKY_HTTPS_PORT`) y HTTP (`LINKY_HTTP_PORT`) solo en `LINKY_SERVER_IP`. Atiende solo el nombre y la IP del servidor (otro Host recibe 421), con TLS 1.2 y 1.3. HTTP responde 308 hacia `https://LINKY_SERVER_NAME`. Un origen fuera de redes privadas (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 127.0.0.0/8, fd00::/8, ::1) recibe 403. Cabeceras: HSTS, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`; sin `Server`. |
| `linky-web` | Modo `multi`, sin puertos publicados. Acepta Host y Origin solo de `https://LINKY_SERVER_NAME` y `https://LINKY_SERVER_IP` (con el puerto si no es 443): cualquier otro Host responde 421. |
| `postgres` | PostgreSQL 18.7 fijada por digest, con los paquetes del sistema al día y sin `gosu` (`web/docker/postgres/`), en la red `datos` (interna: sin salida a internet ni puertos publicados). |

Los tres tienen healthcheck, sistema de archivos de solo lectura, sin capacidades y `no-new-privileges`. La imagen de
`linky-web` no lleva npm (Linky corre con node y tsx) y su build falla si `npm audit` encuentra vulnerabilidades. Los secretos
son los de [Docker](#docker) (`.secrets/` o `LINKY_SECRETS_DIR`), montados como secretos de Docker.

### Instalar

```bash
cp .env.servidor.example .env.servidor   # nombre, IP, puertos y certificado del servidor
npm run servidor:up                      # crea los secretos que falten, compila, levanta y espera a que todo esté sano
npm run servidor:ca                      # copia la raíz de la CA interna a ./linky-ca.crt (solo con LINKY_TLS=internal)
npm run servidor:cuentas -- admin --correo persona@empresa.com --nombre "Nombre Apellido"
```

- `linky-ca.crt` se instala en los equipos del área como entidad de certificación raíz de confianza (Windows, como
  administrador: `certutil -addstore -f Root linky-ca.crt`; o por directiva de grupo). Con el certificado del área
  no se instala nada.
- El enlace que imprime `servidor:cuentas` es el de la primera cuenta admin; las demás se crean en **Personas**.
- En Windows con Docker Desktop, el firewall abre los puertos solo para la red local:

```powershell
New-NetFirewallRule -DisplayName "Linky servidor del área" -Direction Inbound -Protocol TCP -LocalPort 443,80 -Profile Domain,Private -RemoteAddress LocalSubnet -Action Allow
```

### `.env.servidor`

| Variable | Ejemplo | Uso |
| --- | --- | --- |
| `LINKY_SERVER_NAME` | `linky.datos.local` | Nombre con el que se entra (DNS interno o nombre del equipo). URL pública: `https://LINKY_SERVER_NAME`. |
| `LINKY_SERVER_IP` | `192.168.1.10` | IP del servidor en la red interna: los puertos se publican solo en ella. |
| `LINKY_HTTPS_PORT`, `LINKY_HTTP_PORT` | `443`, `80` | Puertos del anfitrión. |
| `LINKY_TLS` | `internal` | `internal`: CA propia del proxy (en el volumen `proxy-data`). Certificado del área: `"/certs/linky.crt /certs/linky.key"`, con los archivos en `.secrets/tls/` (o `LINKY_TLS_DIR`), legibles por el uid 10001, con la cadena completa y el nombre y la IP del servidor. |
| `LINKY_AI_PROVIDER`, `LINKY_AI_MODEL` | `none` | Proveedor de IA; su clave en `.secrets/ai.key`. |
| `LINKY_SECRETS_DIR` | `.secrets` | Carpeta de los secretos. |

### Operar

| Comando | Qué hace |
| --- | --- |
| `npm run servidor:up` | Levanta o actualiza (después de `git pull`) y espera a que los tres servicios estén sanos. |
| `npm run servidor:ps` | Estado y salud de cada servicio. |
| `npm run servidor:down` | Detiene y quita los contenedores; los volúmenes quedan. |
| `npm run servidor:cuentas -- <comando>` | Herramienta de cuentas dentro del contenedor (ver [Cuentas y acceso](#cuentas-y-acceso-modo-multi)). |
| `npm run servidor:ca` | Copia la raíz de la CA interna a `./linky-ca.crt`. |

| Volumen | Contenido |
| --- | --- |
| `linky-servidor_linky-data` | Adjuntos cifrados y espacios de cada persona. |
| `linky-servidor_linky-pg-data` | Base PostgreSQL. |
| `linky-servidor_proxy-data` | CA interna (clave privada) y certificados emitidos. |
| `linky-servidor_proxy-config` | Estado de Caddy. |

Revisión de vulnerabilidades de las tres imágenes (`linky-servidor-proxy`, `linky-servidor-linky-web`,
`linky-servidor-postgres`) con Trivy:

```bash
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:0.76.2 image --scanners vuln --ignore-unfixed linky-servidor-proxy
```

En Docker Desktop el proxy ve como origen la IP de la red de Docker y no la del equipo que se conecta: ahí el filtro
por red lo hace el firewall de Windows (regla de arriba). En Linux el proxy ve la IP real y aplica el 403.

## Cuentas y acceso (modo multi)

En modo `single` se entra directo y no hay contraseñas. En modo `multi` cada persona entra con su correo y su
contraseña; nadie tiene contraseña por defecto.

### Primera cuenta admin

Con la misma configuración del servidor (variables de entorno y base):

```bash
npm run web:cuentas -- admin --correo persona@empresa.com --nombre "Nombre Apellido"
```

En Docker:

```bash
docker compose exec linky-web node /app/web/node_modules/tsx/dist/cli.mjs /app/web/server/cuentas.ts admin --correo persona@empresa.com --nombre "Nombre Apellido"
```

Imprime un enlace de un solo uso (`…/#invitacion=…`, vence en 72 h). Al abrirlo, la persona crea su contraseña y entra.
Desde ahí, el admin crea las demás cuentas en **Personas** (menú de la cuenta) y entrega a cada persona su enlace.

| Comando de `web:cuentas` | Qué hace |
| --- | --- |
| `admin --correo … --nombre …` | Crea una cuenta admin y da su enlace. |
| `enlace --correo …` | Enlace nuevo para fijar contraseña (olvidó la suya o no activó la cuenta); invalida los anteriores y desbloquea. |
| `desbloquear --correo …` | Quita el bloqueo por intentos fallidos. |
| `duena --correo …` | Le pone correo a la dueña de una instalación `single` para que entre en `multi` con su historial. |
| `lista` | Cuentas, rol y estado. |

### Reglas

| Tema | Regla |
| --- | --- |
| Contraseña | argon2id de Node (64 MiB, 3 pasadas, 4 carriles), sal por contraseña, comparación en tiempo constante. De 12 a 128 caracteres; no se aceptan las comunes ni las que contienen el correo o el nombre. |
| Mensajes | El mismo error y el mismo tiempo de respuesta exista o no la cuenta, esté desactivada o no. |
| Bloqueo | Por cuenta desde el 5.º intento fallido y por IP desde el 20.º: 1 minuto, y cada fallo siguiente lo duplica hasta 1 hora. Vence solo; un admin desbloquea la cuenta en Personas o con `web:cuentas`. |
| Sesión | Id nuevo al iniciar sesión y al cambiar la contraseña. Vence a los 7 días o tras 12 h sin uso. Cerrar sesión cierra la actual; "Cerrar sesión en todos los equipos", todas. Cambiar la contraseña cierra las demás. |
| CSRF | Se deriva del id de sesión; en la base solo queda su hash. |
| Límites de peticiones | 600 por minuto y, en las rutas sensibles, uno propio (inicio de sesión 30, enlace 20, conectores y CLI de 10 a 60). Se cuentan por sesión validada o, sin sesión, por IP; detrás del proxy, la IP es la que él agrega. Al pasarse: 429. |
| Roles | `admin` gestiona cuentas (crear, rol, desactivar, desbloquear, enlace nuevo) y consulta la auditoría y los accesos a secretos. `member` solo lo suyo; las rutas de admin le responden 403. La dueña del modo `single` tiene permisos de admin. |
| Auditoría | Inicios de sesión correctos, fallidos y bloqueados, cambios de contraseña, cierres de sesión, accesos denegados y acciones del admin; sin contraseñas, correos ni IP. |
| Accesos a secretos | Cada lectura, escritura y borrado de un secreto: proceso (`web`, `cli`, `mcp`) y su pid, persona, secreto por nombre lógico (`azure.pat`, `ripor.session`, `web.master-key`, `web.vault-key`, `ai.api-key`, `database.password`…), acción y resultado. Nunca el valor. Se ve en Personas → Secretos (`GET /api/admin/secret-access`). |

Al actualizar, la migración 0004 cierra las sesiones abiertas una vez (guardaban el CSRF en claro). En modo `single` la
sesión se vuelve a crear sola.

## Base de datos: SQLite o PostgreSQL

Sin `DATABASE_URL` la web usa SQLite en su directorio de datos: es lo indicado para una persona en su equipo y no
necesita nada más. Con `DATABASE_URL` usa PostgreSQL: es lo indicado para el servidor del área.

### Migraciones

El esquema está en migraciones versionadas: `server/store/migrations/sqlite/` y `server/store/migrations/postgres/`,
archivos `NNNN_nombre.sql` numerados desde 0001, en orden y sin repetir, con el mismo número de versión en los dos
motores. Se admite un hueco mientras llega una migración hecha en paralelo en otra rama: se aplica cuando llega. Al arrancar, la
web aplica las pendientes, cada una en su transacción, y las registra en `schema_migrations` (versión, nombre,
huella y fecha). Volver a arrancar no repite nada.

- Una base SQLite creada antes de las migraciones se reconoce sola: la 0001 es el esquema de siempre y no le cambia
  nada; queda registrada y se aplican las siguientes. No hay que hacer nada.
- Una migración ya aplicada no se edita (si su huella cambia, la web no arranca y lo dice): los cambios van en una
  migración nueva, en las dos carpetas.
- Si la base está en una versión más nueva que el código, la web no arranca: hay que actualizar Linky.
- En PostgreSQL un candado de la base evita que dos instancias que arrancan a la vez migren dos veces.

### PostgreSQL local con Docker

```bash
npm run db:up        # crea las contraseñas en .secrets/ (fuera de git), levanta PostgreSQL y espera a que esté sano
npm run db:down      # lo detiene (los datos quedan en el volumen linky-pg-data)
npm run web:test:pg  # todas las pruebas de la web también contra PostgreSQL (lo levanta y lo detiene si no estaba)
```

El servicio `postgres` de `docker-compose.yml` va en el perfil `postgres` (`docker compose up` a secas no lo arranca).
Imagen PostgreSQL 18.7 fijada por digest, publicada solo en `127.0.0.1:5478` (`LINKY_PG_PORT` para cambiarlo), sin
root, sin capacidades, con sistema de archivos de solo lectura, healthcheck y contraseñas por secretos de Docker. La
primera vez crea dos roles:

| Rol | Para qué |
| --- | --- |
| `linky_admin` | Superusuario, solo para mantenimiento. Contraseña en `.secrets/postgres-admin.password`. |
| `linky` | La web y las pruebas. Sin superusuario ni `BYPASSRLS`, así Row Level Security aplica. Dueño de las bases `linky` (desarrollo) y `linky_test` (pruebas). Contraseña en `.secrets/postgres.password`. |

Para correr la web de tu equipo contra ese PostgreSQL (la contraseña nunca va en la URL):

```bash
# bash
DATABASE_URL=postgres://linky@127.0.0.1:5478/linky LINKY_WEB_DATABASE_PASSWORD_FILE="$PWD/.secrets/postgres.password" npm run web:dev
```

```powershell
# PowerShell
$env:DATABASE_URL = "postgres://linky@127.0.0.1:5478/linky"; $env:LINKY_WEB_DATABASE_PASSWORD_FILE = "$PWD\.secrets\postgres.password"; npm run web:dev
```

Para que el contenedor de la web también lo use, en un `.env` junto a `docker-compose.yml` (ignorado por git):

```bash
LINKY_WEB_DATABASE_URL=postgres://linky@postgres:5432/linky?sslmode=disable
LINKY_WEB_DATABASE_ALLOW_PLAINTEXT=1   # la red interna de Compose no sale del anfitrión
```

y luego `docker compose --profile postgres up -d --build`. Los datos de SQLite no se copian solos a PostgreSQL.

### PostgreSQL en un servidor

- Fuera de loopback la conexión va con TLS y verificación completa del certificado y del nombre (`verify-full`),
  aunque la URL no lo diga. `sslmode=require`, `prefer` o `verify-ca` se rechazan; `sslmode=disable` solo con
  `LINKY_WEB_DATABASE_ALLOW_PLAINTEXT=1`. Si el certificado lo firma una autoridad propia, va en
  `LINKY_WEB_DATABASE_CA_FILE`.
- La web debe conectarse con un rol sin superusuario ni `BYPASSRLS` (si no, lo avisa al arrancar): con él,
  cada consulta solo ve las filas de la persona de la petición, aunque el código olvidara filtrar.
- El contenido sigue cifrado por Linky antes de llegar a la base: la clave nunca viaja en las consultas.

## Variables de entorno

| Variable | Valor por defecto | Uso |
| --- | --- | --- |
| `LINKY_AI_PROVIDER` | `none` | `openai`, `anthropic`, `google`, `vertex`, `mistral` o `deepseek`. Sin proveedor, el chat funciona con acciones directas. |
| `LINKY_AI_MODEL` | según proveedor | Modelo exacto. |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `MISTRAL_API_KEY`, `DEEPSEEK_API_KEY` | | Clave del proveedor elegido. |
| `LINKY_AI_API_KEY_FILE` | | Archivo con la clave del proveedor elegido. En Docker es `.secrets/ai.key` (lo crea `npm run docker:init` vacío). La variable de la clave tiene prioridad. |
| `GOOGLE_VERTEX_PROJECT`, `GOOGLE_VERTEX_LOCATION` | | Vertex AI (credenciales por ADC de GCP). |
| `LINKY_AI_CONTEXT_CHARS` | `140000` | Presupuesto de contexto por turno; lo más antiguo se resume (el historial completo se conserva). |
| `LINKY_EMBED_PROVIDER` / `LINKY_EMBED_MODEL` | `auto` | Embeddings de la memoria (`openai`, `google`, `vertex`, `mistral`, `none`). Sin ellos, la búsqueda es por palabras. |
| `LINKY_AI_MAX_STEPS` | `16` | Pasos máximos (llamadas a herramientas) por turno. |
| `LINKY_STT_PROVIDER` / `LINKY_STT_MODEL` | `browser` | `openai` para transcribir en el servidor; si no, el dictado del navegador. |
| `LINKY_WEB_TENANCY` | `single` | `multi`: cada usuario con su espacio y bóveda. |
| `LINKY_WEB_MASTER_KEY` / `_FILE` | llavero | Clave maestra (32 bytes base64). Obligatoria en `multi` y en Docker. |
| `LINKY_WEB_SECRET_BACKEND` | `keyring` | `vault` en servidores sin llavero. |
| `LINKY_WEB_PUBLIC_URL` | `http://127.0.0.1:4780` | Origen público (https fuera de loopback). |
| `LINKY_WEB_EXTRA_URLS` | | Otras direcciones `https` por las que se entra, separadas por coma (p. ej. la IP del servidor). Se suman al Host y al Origin permitidos. |
| `LINKY_WEB_PORT`, `LINKY_WEB_HOST` | `4780`, `127.0.0.1` | Escucha. |
| `LINKY_WEB_ALLOW_HTTP` | `0` | `1` solo en un contenedor publicado en el loopback del anfitrión. |
| `LINKY_WEB_DATA_DIR` | `~/.linky-web` | Base SQLite, adjuntos y espacios de cada persona. |
| `LINKY_WEB_INTERACTIVE_LOGIN` | `1` | `0` donde no hay pantalla para la ventana de inicio de sesión (Google, Ripor). En modo `multi` siempre es `0`: la ventana se abriría en el servidor. |
| `LINKY_WEB_OPEN_BROWSER` | `1` | Abre la web al arrancar (solo en loopback). |
| `LINKY_WEB_MAX_UPLOAD_MB` | `25` | Tamaño máximo por adjunto. |
| `LINKY_WEB_FILE_QUOTA_MB`, `LINKY_WEB_FILE_QUOTA_COUNT` | `2048`, `5000` | Cuota de adjuntos por persona: espacio total y número de archivos. |
| `LINKY_WEB_FILE_RETENTION_DAYS` | `365` | Días que se guarda un adjunto desde la carga. |
| `LINKY_WEB_FILE_ORPHAN_HOURS` | `24` | Horas que se guarda un adjunto que ninguna conversación usa. |
| `LINKY_WEB_SESSION_HOURS` | `168` | Vigencia máxima de una sesión. |
| `LINKY_WEB_IDLE_HOURS` | `12` | Horas sin uso tras las que se cierra la sesión. |
| `LINKY_WEB_INVITE_HOURS` | `72` | Vigencia de los enlaces para activar la cuenta o fijar una contraseña nueva. |
| `DATABASE_URL` | | PostgreSQL (`postgres://usuario@servidor:5432/base`). Sin ella, SQLite en el directorio de datos. |
| `LINKY_WEB_DATABASE_PASSWORD_FILE` | | Archivo con la contraseña de la base (secreto de Docker). Tiene prioridad sobre la de la URL. |
| `LINKY_WEB_DATABASE_CA_FILE` | | Certificado (PEM) de la autoridad del servidor PostgreSQL, si no es pública. |
| `LINKY_WEB_DATABASE_ALLOW_PLAINTEXT` | `0` | `1` permite `sslmode=disable` fuera de loopback; solo en una red privada del mismo anfitrión. |
| `LINKY_PG_PORT` | `5478` | Puerto del anfitrión para el PostgreSQL de `docker-compose` (siempre en `127.0.0.1`). |

Nadie configura su IA: el proveedor y la clave los define quien despliega.
