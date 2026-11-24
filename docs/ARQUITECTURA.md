# Arquitectura de Linky

Todo pasa por el CLI de Linky (`agent/lib/cli/main.ts`). El servidor MCP y la web no hablan con Azure, Ripor ni
Google: ejecutan el CLI en un proceso hijo con tiempo máximo y lo cierran al terminar.

## Componentes

```mermaid
flowchart TB
  persona(["Persona"])

  subgraph asistente["Asistente de IA de la persona"]
    ia["Asistente de IA"]
    skills["Skills y reglas<br>skills/*/SKILL.md · AGENTS.md"]
    mcp["Servidor MCP<br>agent/lib/mcp · stdio"]
  end

  subgraph web["Interfaz web · web/"]
    cliente["Cliente React + Vite<br>web/client"]
    fastify["Servidor Fastify<br>web/server"]
    auth["Sesiones y roles<br>security/auth.ts · admin.ts"]
    motor["Motor de chat y memoria<br>chat/engine.ts · memory/"]
    proveedor["Proveedor de IA<br>AI SDK · LINKY_AI_PROVIDER"]
    files["Adjuntos cifrados en disco<br>files/files.ts"]
    store[("Store: SQLite o PostgreSQL<br>store/ · migraciones")]
    keyring["Cifrado AES-256-GCM<br>clave por persona (HKDF)"]
  end

  cli["CLI de Linky<br>agent/lib/cli/main.ts"]
  servsec["Servicio de secretos con auditoría<br>agent/lib/security/secretStore.ts"]
  datos[("~/.linky<br>perfil, previews, journal,<br>registro de accesos a secretos")]
  secretos[("Llavero del sistema<br>o bóveda vault.json")]
  nav["Navegador de Linky<br>Playwright · browser-profiles/linky"]

  subgraph servicios["Servicios"]
    azure["Azure DevOps<br>REST con PAT"]
    ripor["Ripor<br>HTTP con cookies"]
    google["Google Calendar · Gmail · Chat"]
    git["Repos git locales"]
  end

  persona --> ia
  persona --> cliente
  ia -.->|lee| skills
  ia -->|herramientas MCP| mcp
  ia -->|npm run linky| cli
  mcp -->|proceso hijo| cli
  cliente -->|HTTPS · SSE| fastify
  fastify --> auth
  fastify --> motor
  fastify --> files
  motor --> proveedor
  motor -->|"herramientas, proceso hijo por persona"| cli
  auth --> store
  motor --> store
  files --> store
  keyring --- store
  keyring --- files
  keyring -.->|LINKY_VAULT_KEY| cli
  keyring -.->|clave maestra| servsec
  cli --> datos
  cli --> servsec
  servsec --> secretos
  servsec -.->|"accesos: CLI y MCP"| datos
  servsec -.->|"accesos: web"| store
  cli --> azure
  cli --> ripor
  cli --> git
  cli --> nav
  nav -->|sin ventana| google
  nav -.->|ripor login| ripor
  nav -.->|azure login| azure
```

| Pieza | Código | Qué hace |
|---|---|---|
| CLI | `agent/lib/cli/` | Comandos con salida JSON; reglas de jornada, previews, aprobación y journal. Contrato de salida en `output.ts` (stdout: un JSON; error `{ ok: false, error, siguiente }`; `--help` por grupo), argumentos en `args.ts` (`--opcion valor` o `--opcion=valor`) y la lista de comandos en `commands.ts`. |
| Módulos compartidos | `storage/jsonFile.ts`, `planning/dates.ts`, `security/hash.ts`, `security/redact.ts`, `azure/http.ts` | Archivos JSON locales privados y atómicos (un archivo dañado es un error, nunca un registro vacío); fechas en la zona de la jornada; huellas SHA-256 de previews; errores sin cookies ni credenciales; lecturas de Azure con tiempo máximo y reintentos acotados (las escrituras no reintentan). |
| Servidor MCP | `agent/lib/mcp/server.ts`, `tools.ts` | Traduce cada herramienta tipada a un comando del CLI, con los parámetros validados contra su esquema y pasados como `--opcion=valor`. Las que usan el navegador van de a una. Los comandos sin herramienta están en `cli/commands.ts` (`CLI_ONLY`) con su razón. |
| Skills | `skills/linky-*/SKILL.md` | Flujo y reglas que sigue el asistente con cada servicio. |
| Web | `web/server/`, `web/client/` | Chat con las mismas herramientas del MCP más las suyas (`linky/tools.ts`); aprobación con botones. |
| Store | `web/server/store/` | SQLite (`node:sqlite`) sin `DATABASE_URL`; PostgreSQL (`pg`) con ella, con Row Level Security por persona. Tablas en [MODELO-DE-DATOS.md](MODELO-DE-DATOS.md). |
| Cifrado de la web | `web/server/security/crypto.ts`, `store/sealed.ts` | Claves `data`, `files`, `files-mac` y `vault` por persona, derivadas de la clave maestra. |
| Espacio por persona | `web/server/linky/workspace.ts` | Modo `single`: el `~/.linky` y el llavero de la dueña. Modo `multi`: `users/<id>/linky` y su bóveda. |
| Servicio de secretos | `agent/lib/security/secretStore.ts`, `secretAudit.ts` | Una sola entrada (`openSecretStore`) para PATs, cookies de Azure y Ripor y la clave maestra de la web: llavero del sistema o, con `LINKY_VAULT_KEY`, bóveda cifrada. Registra cada acceso (proceso, secreto por nombre lógico, acción, resultado), nunca el valor. |
| Auditoría de secretos | `web/server/security/secretAccess.ts` | En la web, a la tabla `secret_access` (el admin la ve en Personas → Secretos); cada llamada al CLI deja sus accesos en un archivo propio que pasa a la base. Sin la web, a `~/.linky/secrets/access-log.jsonl` (`linky secrets audit`). |
| Navegador de Linky | `agent/lib/browser/` | Un perfil propio (Chrome o Edge). Inicio de sesión visible una vez; Calendar, Gmail y Chat sin ventana. |
| Calendar y Gmail | `agent/lib/calendar/`, `agent/lib/mail/`, `browser/googleRead.ts` | Calendar: exportación con reintentos y, si no llega, la vista del día. Gmail: tiempo por paso y reintentos. Cada falla se clasifica en sesión vencida, Google lento o página cambiada; `day` sale con lo que cargó y `fuentes` dice qué faltó. |
| Azure DevOps | `agent/lib/azure/` | REST con el PAT de cada organización; `azure login` guarda la cookie como alternativa. `tasks.ts`: crear y avanzar Tasks con aprobación; `fakeHttp.ts`: doble HTTP de Azure para pruebas y `--mock`. |
| Ripor | `agent/lib/ripor/http/` | Las mismas peticiones del formulario de `ripor.co/u/horas` con la sesión guardada. |
| Desarrollo | `agent/lib/dev/` | `git` sobre los repos registrados y PRs por la API de Azure. |
| Adaptador eve | `agent/agent.ts`, `agent/tools/` | Opcional: herramientas sobre el núcleo para el agente eve. |

## Despliegue en el servidor del área

`compose.servidor.yml` (instalación y operación en [web/README.md](../web/README.md#servidor-del-área)).

```mermaid
flowchart LR
  equipos(["Equipos del área<br>red interna"])
  externo(["Origen fuera de<br>redes privadas"])

  subgraph anfitrion["Servidor del área · compose.servidor.yml"]
    subgraph borde["Red borde"]
      proxy["proxy · Caddy 2.11.9<br>LINKY_SERVER_IP: 443 HTTPS, 80 → 308<br>TLS 1.2 y 1.3 · cabeceras de seguridad"]
      web["linky-web · modo multi<br>4780 sin publicar<br>Host y Origin validados"]
    end
    subgraph datos["Red datos · interna, sin salida"]
      pg[("postgres 18.7<br>Row Level Security")]
    end
    secretos[/"Secretos de Docker<br>master.key · ai.key · contraseñas"/]
    vols[("Volúmenes<br>linky-data · linky-pg-data<br>proxy-data · proxy-config")]
  end

  servicios["Azure DevOps · proveedor de IA"]

  equipos -->|"HTTPS por nombre o IP"| proxy
  externo -.->|403| proxy
  proxy -->|"HTTP dentro de la red borde"| web
  web --> pg
  web -->|HTTPS| servicios
  secretos -.-> web
  secretos -.-> pg
  vols --- proxy
  vols --- web
  vols --- pg
```

| Capa | Control |
|---|---|
| Publicación | Puertos 443 y 80 solo en `LINKY_SERVER_IP`. En Windows, regla de firewall para `LocalSubnet`. |
| `proxy` | Origen fuera de 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, loopback o fd00::/8: 403. Host distinto del nombre o la IP del servidor: 421. HTTP: 308 a `https://LINKY_SERVER_NAME`. TLS 1.2 y 1.3 con la CA interna o el certificado del área. HSTS, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`. |
| `linky-web` | Host y Origin contra `LINKY_WEB_PUBLIC_URL` y `LINKY_WEB_EXTRA_URLS` (421 y 403), sesión, CSRF y roles (ver [Una petición a la web](#una-petición-a-la-web)). |
| `postgres` | Solo en la red `datos`, sin puertos publicados. La web entra con el rol `linky` (sin superusuario ni `BYPASSRLS`). |

Los tres servicios: imagen base fijada por digest, healthcheck, sin root, sistema de archivos de solo lectura, sin
capacidades y `no-new-privileges`.

## Escrituras: preview, aprobación y escritura

Aplica a Azure (`preview --day` → `apply`, `azure task preview` → `azure task apply`, `azure hours --apply`), Ripor
(`ripor preview` → `ripor apply`) y Google Chat (`chat draft` → `chat send`). En `azure task apply` la revalidación
incluye la revisión de la Task en Azure y la huella de cada imagen adjunta.

```mermaid
sequenceDiagram
  actor P as Persona
  participant A as Asistente o web
  participant C as CLI de Linky
  participant D as Azure, Ripor o Chat

  A->>C: preview
  C->>D: lee el estado actual
  C-->>A: preview con snapshotHash, guardado en un archivo
  A->>P: muestra el preview
  P->>A: "sí" o botón Aprobar
  A->>C: apply --approve --snapshot hash
  C->>C: revalida reglas y que el hash coincida
  C->>C: journal en pending
  C->>D: escribe
  C->>D: verifica el resultado
  alt cuadra
    C-->>A: ok
  else falla la red o no cuadra
    C-->>A: unknown: bloquea nuevas escrituras
    A->>C: reconcile o ripor reconcile
  end
```

En la web, el modelo solo solicita la escritura: la herramienta de aplicar no tiene ejecución propia. La solicitud
queda en `approvals` (cifrada) y se ejecuta cuando la persona pulsa **Aprobar**, si el snapshot coincide con el último
preview que vio. Cada decisión queda en la auditoría.

## Una petición a la web

```mermaid
flowchart TD
  req["Petición a una ruta /api<br>(la ruta que responde, no la URL tal como llega)"] --> host{"¿Host esperado?"}
  host -->|no| r421["421"]
  host -->|sí| origen{"¿POST, PUT, PATCH o DELETE<br>con Origin permitido?"}
  origen -->|no| r403a["403"]
  origen -->|sí| publica{"¿Ruta pública?<br>health, login, aceptar invitación"}
  publica -->|sí| limite
  publica -->|no| sesion{"¿Cookie linky_sid con sesión<br>vigente y cuenta activa?"}
  sesion -->|"no, modo single y GET"| duena["Crea la sesión de la dueña"] --> csrf
  sesion -->|"no, modo multi"| r401["401: iniciar sesión"]
  sesion -->|sí| csrf{"¿CSRF válido<br>en escrituras?"}
  csrf -->|no| r403b["403"]
  csrf -->|sí| rol{"¿Ruta de admin<br>y rol member?"}
  rol -->|sí| r403c["403 y auditoría"]
  rol -->|no| limite{"¿Dentro del límite de peticiones?<br>por sesión, o por IP sin sesión"}
  limite -->|no| r429["429"]
  limite -->|sí| ruta["Ruta"]
  ruta --> datos[("Store: solo filas de la persona")]
```

El servidor HTTP (`web/server/http.ts`) es el mismo en el arranque y en las pruebas: cabeceras, límites de peticiones
y un manejador de errores que solo deja salir los errores esperados (`server/errors.ts`) con su mensaje; cualquier
otro sale como "Algo falló de nuestro lado" y su detalle queda en el log del servidor.

Reglas de contraseña, bloqueo y sesión en [web/README.md](../web/README.md#cuentas-y-acceso-modo-multi); roles en
[ROLES-Y-PERMISOS.md](ROLES-Y-PERMISOS.md).
