# Guía de administración

Para quien opera Linky en el servidor del área (rol `admin` y acceso al servidor). El detalle de cada variable y
comando está en [web/README.md](../web/README.md); aquí va el orden y las decisiones. Para el día a día de las
personas: [manual de uso](MANUAL-DE-USO.md); para incidentes: [soporte](SOPORTE.md).

## Contenido

1. [Instalación en el servidor](#instalación-en-el-servidor)
   · [Entrar por túnel](#entrar-por-túnel) · [Publicar en internet](#publicar-en-internet)
2. [Cuentas](#cuentas)
3. [Roles](#roles)
4. [Secretos y clave maestra](#secretos-y-clave-maestra)
5. [Actualizaciones](#actualizaciones)
6. [Verificación de seguridad](#verificación-de-seguridad)
7. [Uso del asistente](#uso-del-asistente)
8. [Incorporación de las personas](#incorporación-de-las-personas)
9. [Recordatorios del registro diario](#recordatorios-del-registro-diario)
10. [Informe de horas del área](#informe-de-horas-del-área)
11. [Respaldos](#respaldos)
12. [Monitoreo](#monitoreo)

## Instalación en el servidor

Linky corre en modo `multi` (cuentas con contraseña, un espacio por persona) con tres servicios de Docker: `proxy`
(Caddy, HTTPS), `linky-web` y `postgres`. Diagrama y controles por capa:
[ARQUITECTURA.md](ARQUITECTURA.md#despliegue-en-el-servidor-del-área).

| Necesitas | Detalle |
|---|---|
| Máquina | Linux (Ubuntu 24.04 o similar), 4 núcleos, 8 GB de memoria y 40 GB de disco. Mínimo: 2 núcleos y 4 GB |
| Programas | Docker con Compose y git. Nada más |
| Red | Una IP fija en la red interna y un registro DNS que apunte a ella |
| Salida por HTTPS | `dev.azure.com`, `ripor.co`, `*.googleapis.com`, `accounts.google.com`, `calendar.google.com` y el proveedor de IA; para instalar y actualizar, además `github.com`, Docker Hub, `registry.npmjs.org`, `deb.debian.org`, `dl-cdn.alpinelinux.org` y `proxy.golang.org` |

```bash
git clone https://github.com/ldikay99/linky.git
cd linky
./servidor.sh instalar --servidor linky.empresa.com --correo persona@empresa.com --nombre "Nombre Apellido"
```

El comando revisa la máquina, crea `.env.servidor` y los secretos, compila, levanta los tres servicios, espera a que
estén sanos y crea la primera cuenta admin: su contraseña inicial se muestra una sola vez. Si algo de la máquina no
sirve, lo dice y no instala nada; `./servidor.sh revisar` hace solo esa revisión. Se puede repetir sin riesgo.

1. **Guarda `.secrets/master.key`** en otro lugar: sin ella no se abren los datos ni los respaldos.
2. **Certificado.** Con la CA propia (por defecto), instala `linky-ca.crt` en los equipos del área como entidad raíz de
   confianza (Windows, como administrador: `certutil -addstore -f Root linky-ca.crt`, o por directiva de grupo). Con un
   certificado de la empresa no se instala nada: copia `linky.crt` (con la cadena) y `linky.key` en `.secrets/tls/`, pon
   `LINKY_TLS="/certs/linky.crt /certs/linky.key"` en `.env.servidor` y vuelve a correr `./servidor.sh instalar`.
3. **Inteligencia artificial.** Agrega las conexiones en el panel **Inteligencia artificial**, o en `.env.servidor` con la
   clave en `.secrets/ai.key`. El panel manda sobre el archivo. Cada proveedor admite varias conexiones, cada una con su
   nombre, llave y modelo (por ejemplo «Producción» y «Pruebas»): **Agregar**, **Editar** (una llave nueva se prueba antes
   de reemplazar la guardada), **Hacer principal** y **Quitar** (con confirmación). La principal responde la conversación y
   las demás la respaldan, en el orden de la lista, si falla por saldo, cuota, llave o caída. Cada conexión muestra su saldo
   (donde el proveedor lo informa) y su consumo.

   **Modelo recomendado para el servidor del área: Anthropic, `claude-sonnet-5-5` con effort `low`.** En `.env.servidor`:
   `LINKY_AI_PROVIDER=anthropic`, `LINKY_AI_MODEL=claude-sonnet-5-5`, `LINKY_AI_EFFORT=low`, y la llave en
   `.secrets/ai.key`. `LINKY_AI_EFFORT` acepta un valor para todos (`low`) o por modelo (`claude-opus-5-5=medium`).
   Medido con las instrucciones y las herramientas reales de Linky, en pedidos de un paso (qué me falta en Ripor, revisar
   mi día, detalle de una Task, buscar una HU), dos corridas:

   | Modelo (effort) | Herramienta y argumentos bien a la primera | Tiempo por llamada | Costo por llamada con caché |
   |---|---|---|---|
   | `claude-sonnet-5-5` (low) | 20 de 20 | 0,5 a 0,8 s | ~US$ 0,0016 |
   | `claude-haiku-5-5` (low) | 20 de 20 | 0,7 a 1,5 s | ~US$ 0,00015 |
   | `claude-opus-5-5` (low) | 20 de 20 | 1,6 a 2,0 s | ~US$ 0,0032 |
   | `deepseek-flash` (referencia) | 20 de 20 | 0,9 a 2,3 s | — |

   Sonnet es el más rápido con el mismo acierto; Haiku cuesta unas diez veces menos y conviene para tareas internas
   (revisión de uso, resúmenes, revisor de solicitudes) cuando se separen del chat; Opus no mejora el acierto y cuesta el
   doble. La caché de Anthropic queda activa (instrucciones fijas, herramientas base y conversación): desde la segunda
   llamada se lee de caché casi todo el prefijo.

   También se midieron pedidos de varios pasos con Azure, Ripor y Google simulados (revisar el día, registrar las horas en
   Azure y en Ripor, crear una automatización, pedirle una HU al líder, crear una Task, subir el informe de horas a Drive,
   armar un Excel, revisar las reglas del sprint del equipo y un pedido ambiguo). Con `low` el modelo eligió bien las
   herramientas y el orden en todos: los cambios llegaron a la tarjeta de permiso sin escribir antes, lo que faltaba (la
   descripción de una Task, el estilo, el día que no se podía respaldar) lo preguntó en vez de inventarlo y el pedido ambiguo
   terminó en una pregunta. Cada pedido tardó de 5 a 12 s en 2 a 4 vueltas de modelo, más una revisión corta de 1 s al
   comenzar. `medium` no mejoró ninguno y piensa más, así que `low` basta para todas estas tareas. Costo por pedido: entre
   US$ 0,005 y 0,02 con la caché caliente; la primera llamada de cada cinco minutos y cada herramienta que se abre a mitad
   del turno reescriben unos 10.000 tokens de caché (hasta US$ 0,14 en la automatización, de cuatro vueltas).
4. **Google.** Publica el [puente](#puente-de-google) (sin Google Cloud) o activa [Continuar con Google](#continuar-con-google).
5. **Más gente a la vez.** Cada consulta que hace una persona ocupa unos 140 MB mientras dura, y Linky corre hasta dos por
   núcleo; las demás esperan turno. Los procesos quedan listos un par de minutos para la misma persona (unos 80 MB cada uno) y salen
   si otra necesita el lugar. Con `LINKY_WEB_MEMORIA=2g` caben 10 a la vez y con `4g`, 25.

Los puertos se publican solo en `LINKY_SERVER_IP` y el proxy atiende únicamente redes privadas. El proxy no guarda en búfer las respuestas: el chat y `/api/live` (avisos y mensajes en vivo, SSE) llegan al instante. Tabla completa de
variables: [web/README.md](../web/README.md#envservidor). En Windows con Docker Desktop se usa `npm run servidor:up`
([pasos](../web/README.md#instalar)).

Si otro programa ya usa los puertos 443 u 80, instala en otros: `--puerto 8443 --puerto-http 8080`.

### Entrar por túnel

Si la máquina no tiene IP pública ni puertos abiertos, se entra con un túnel SSH que reenvía el puerto de Linky. El proxy
solo atiende la red interna, así que el reenvío debe salir desde la propia máquina (`-L`), no con un túnel directo al puerto
de Linky. En Google Cloud, con permiso de IAP sobre la máquina:

```bash
gcloud compute ssh <máquina> --zone <zona> --project <proyecto> --tunnel-through-iap -- -N -L 8443:<LINKY_SERVER_IP>:8443
```

Mientras la ventana siga abierta, Linky está en `https://<LINKY_SERVER_NAME>:8443` (por ejemplo `https://linky.localhost:8443`;
los navegadores resuelven `*.localhost` al propio equipo). El puerto local debe ser el mismo de `LINKY_HTTPS_PORT`. Con la CA
propia, instala `linky-ca.crt` una vez para que el navegador no avise del certificado.

### Publicar en internet

Para que las personas entren desde cualquier lugar con su correo y contraseña, sin túneles ni instalar nada. Sirve aunque otra
aplicación de la misma máquina ya use el 443: a ella se sigue llegando igual desde la red privada.

```bash
./servidor.sh publicar --ip <IP pública>   # dice qué va a hacer, pregunta y lo hace
./servidor.sh despublicar                  # vuelve a la red interna y borra las reglas
```

| Necesitas | Detalle |
|---|---|
| Linky instalada | En la red interna, con `./servidor.sh instalar` |
| IP pública fija | Asignada a la máquina, con el 443 abierto en el firewall de la nube. No hace falta abrir el 80 |
| Permiso | `sudo` en la máquina, para la regla de red |

- **Dirección.** `https://linky.<ip-con-guiones>.sslip.io`, sin comprar un dominio. Con uno propio que apunte a la IP:
  `--nombre linky.empresa.com`.
- **Certificado.** De Let's Encrypt, sin avisos en el navegador ni correo de registro. Linky lo saca y lo renueva sola por el 443.
  Si Let's Encrypt no da más certificados para ese nombre (el límite de `sslip.io` es compartido), Linky queda en `https://<IP>`
  con un certificado de seis días que también renueva sola. El comando termina diciendo cuál quedó.
- **La otra aplicación.** Su contenedor y sus reglas no se tocan. Antes y después, el comando compara cómo responde (código,
  destino y certificado); si algo cambia, deshace todo.
- **Lo demás de la máquina.** Desde internet no se llega a los puertos que publican otros contenedores. Las redes privadas y el
  túnel IAP siguen igual. Si tu red interna usa direcciones públicas, agrégalas en `LINKY_PUBLICADO_RESPETAR` antes de publicar.
- **Reinicios.** La regla se pone antes de que Docker arranque y se repone sola si algo la borra.
- **Google.** La URI de redirección pasa a ser la dirección pública (`./servidor.sh revisar` la muestra). Google no acepta
  direcciones IP.

`revisar`, `instalar`, `actualizar`, `volver` y `estado` reconocen este modo. Cómo funciona por dentro:
[ARQUITECTURA.md](ARQUITECTURA.md#publicada-en-internet).

### Puente de Google

Calendar, correos del día y hojas de cálculo de cada persona, sin costo y sin Google Cloud. Si Linky está publicada en internet se
actualiza siempre; por un túnel o en la red interna, mientras cada persona la tiene abierta. Se publica una vez desde **Personas → Plataforma → Puente de Google**, donde están los pasos y el código;
ahí mismo se ve cuántas personas están conectadas. Permisos, cuotas, hojas y prueba: [PUENTE-DE-GOOGLE.md](PUENTE-DE-GOOGLE.md).
El [plan del área](MANUAL-DE-USO.md#plan-de-trabajo-del-área) (pestañas por persona y filas nuevas) necesita la versión 4 del puente:
al actualizar Linky, publica la versión nueva del script en el mismo proyecto y cada persona pulsa **Volver a conectar Google**.

### Cuenta del área para Google Chat

Una cuenta de Google del área (por ejemplo, la de Data), aparte de la de cada persona, con la que Linky lee el espacio del
equipo (mensajes, hilos y menciones) y escribe en él con hilos y menciones de verdad, por la **Google Chat API** con OAuth de
usuario: funciona en el servidor, sin navegador. La usan las automatizaciones de todas las personas («cuando responden en un
hilo», «volver a revisar y responder en el hilo», solicitudes por Google Chat). Sin ella, se publica solo por el enlace del
espacio.

**1. Proyecto de Google Cloud** (una vez, con una cuenta de la empresa que pueda crear proyectos; si ya está el de
«Continuar con Google», sirve ese mismo).

1. En `console.cloud.google.com`, arriba, el selector de proyectos › **Proyecto nuevo**: nombre `Linky`, la organización de la
   empresa › **Crear**. Déjalo seleccionado.
2. **APIs y servicios › Biblioteca**: busca **Google Chat API** › **Habilitar**.
3. **APIs y servicios › Google Chat API › Configuración** (Google la pide aunque Linky no sea un bot): nombre de la app
   `Linky`, una URL de avatar (una imagen `https` cualquiera, p. ej. el logo de la empresa) y una descripción. Desmarca las
   **funciones interactivas**. En **Visibilidad**, la cuenta del área (o el dominio). **Guardar**.
4. **Google Auth Platform › Branding** (o **Pantalla de consentimiento de OAuth**): tipo de usuario **Interno** (solo cuentas
   de la empresa y sin revisión de Google), nombre `Linky` y el correo de soporte. En **Acceso a los datos**, agrega estos
   permisos: `chat.messages.readonly`, `chat.messages.create`, `chat.spaces.readonly`, `chat.memberships.readonly`,
   `userinfo.email` y `openid`. Son los únicos que Linky pide.
5. **Google Auth Platform › Clientes › Crear cliente**: tipo **Aplicación web**, nombre `Linky cuenta del área`. En **URIs de
   redireccionamiento autorizados** pega la **dirección de regreso** que muestra el conector de Linky, tal cual (por ejemplo
   `https://linky.empresa.com/cuenta-area`, o `http://localhost:4780/cuenta-area` si entras por un túnel). Google no acepta una
   IP: conecta entrando por el nombre del servidor o por el túnel. **Crear** y copia el **ID de cliente** y el **secreto**.

**2. En Linky** (**Conectores › Google Chat › Cuenta del área para Google Chat**).

1. Admin: pega el **ID de cliente** y el **secreto del cliente** › **Guardar el cliente OAuth** (queda cifrado con la clave
   maestra). Si el servidor trae `LINKY_GOOGLE_CHAT_CLIENT_ID` y `LINKY_GOOGLE_CHAT_CLIENT_SECRET_FILE`, o ya está el cliente de
   «Continuar con Google», este paso no aparece (ese proyecto debe tener la Chat API y la dirección de regreso).
2. Admin o líder: **Conectar la cuenta del área**. Google pide la cuenta: elige la **del área** (no la tuya), marca todos los
   permisos y **Continuar**. Vuelve a Linky conectada.
3. **Espacio de Google Chat**: elige el del equipo (la cuenta del área debe ser miembro) › **Usar este espacio**.
4. **Probar**: dice con qué cuenta y cuántos mensajes ve (no muestra su contenido).

Linky lee el espacio cada pocos minutos con la misma pasada de las automatizaciones, y lo leído vale un minuto para todas: muy
lejos de las cuotas de la Chat API. El permiso (token de actualización) queda cifrado con la clave maestra; el de acceso, solo
en memoria. Si Google deja de aceptarlo (lo quitaron en `myaccount.google.com/permissions`, cambió la contraseña de la cuenta
o la desactivaron), quien la conectó y los admins reciben un aviso una vez y el conector muestra **Conectar otra vez con
Google**. **Cambiar espacio** elige otro; **Desconectar** quita el permiso en Google y lo borra (el cliente OAuth se queda).
Para cambiar el cliente, el admin lo quita y pone otro.

En el equipo de una persona y sin cliente OAuth, la cuenta del área también puede usar el navegador de Linky: se pega la
dirección del espacio y **Iniciar sesión** abre una ventana. En un servidor no hay esa opción.

### Videos de evidencia

Cada persona adjunta videos que su navegador comprime antes de subirlos, así que el servidor no hace ese trabajo. Cuánto pueden durar es un
tope más de **Inteligencia artificial**: entre 30 y 600 segundos (180 de entrada, o `LINKY_WEB_VIDEO_SECONDS`); rige desde el siguiente video. Cada uno queda de hasta el tamaño máximo por adjunto y cuenta para la cuota de su dueño.

### Continuar con Google

Conecta Calendar y Gmail con un clic y tiene prioridad sobre el puente. Lo activa quien administra el Google Cloud de la empresa:

1. El nombre del servidor debe ser un dominio real (`linky.empresa.com`), aunque solo exista en el DNS interno: Google no
   acepta nombres `.local` ni direcciones IP.
2. En un proyecto de Google Cloud, habilita **Google Calendar API** y **Gmail API**.
3. En **Pantalla de consentimiento de OAuth**, tipo **Interno** (así no requiere verificación de Google), con los permisos
   `calendar.events.readonly` y `gmail.readonly`.
4. En **Credenciales**, crea un **ID de cliente de OAuth** de tipo **Aplicación web** con la URI de redirección
   `https://<LINKY_SERVER_NAME>/` (con el puerto si no es 443 y con la barra final).
5. En `.env.servidor`: `LINKY_GOOGLE_CLIENT_ID` y `LINKY_GOOGLE_DOMAIN` (el dominio de las cuentas). El secreto va en
   `.secrets/google.secret`. Aplica con `./servidor.sh instalar`.

Linky solo pide lectura. El permiso de cada persona queda cifrado en su bóveda, y **Desconectar** lo quita también en
Google.

Las personas no configuran su IA: el proveedor y la clave los define quien despliega.

## Cuentas

Las cuentas las crea el admin con el correo de la persona como usuario y una contraseña inicial. La persona entra con
ellos y Linky le pide cambiarla antes de hacer cualquier otra cosa; la nueva debe ser distinta de la inicial.

- **Crear una cuenta**: en la web, menú de tu cuenta → **Personas** → nombre, correo, contraseña inicial, rol en Linky
  (**Usuario**, **Líder** o **Admin**), «A cargo de» y etiqueta en Azure → **Crear cuenta**; entrega la contraseña
  inicial a la persona.
- **Editar datos**: en **Personas** cambia el nombre o el correo de una cuenta (el correo no puede repetirse; queda en la
  auditoría). El rol, la persona a cargo, la etiqueta y la **Cuenta en Azure** (solo si en Azure usa otro correo) se
  cambian en la misma fila.
- **Contraseña nueva** (la olvidó): en **Personas** → **Contraseña nueva**, o
  `npm run servidor:cuentas -- clave --correo <correo>` (genera una al azar y la muestra una vez). Cierra sus sesiones,
  quita el bloqueo y la persona la cambia al entrar.
- **Desbloquear** a quien falló 5 veces: en **Personas**, o
  `npm run servidor:cuentas -- desbloquear --correo <correo>`. El bloqueo también vence solo (1 minuto, y se duplica
  con cada fallo hasta 1 hora). Lo que intente otra persona desde otro lugar no bloquea el equipo de siempre.
- **Quién entra y quién lo intenta**: **Personas → Ingresos**, con la hora, el equipo y la dirección.
- **Desactivar** a quien sale del área: en **Personas** (queda como «Desactivada»; **Reactivar** la devuelve).
- **Ver cuentas**: `npm run servidor:cuentas -- lista`.
- **Recuperar el acceso de admin** si nadie puede entrar: `npm run servidor:cuentas -- admin --correo … --nombre …`.

Contraseñas, sesiones y bloqueo: [web/README.md](../web/README.md#cuentas-y-acceso).

<p align="center">
  <img src="assets/web-personas.png" alt="Panel Personas" width="720">
</p>

## Roles

| Rol | Quién | Puede |
|---|---|---|
| `usuario` | Cada persona del área | Registrar su propio día y trabajar sus Tasks bajo HU existentes. Ve solo lo suyo |
| `lider` | Quien tiene un equipo | Lo mismo, más ver las horas de su equipo y quién lo etiqueta en Azure, crearle HU y Tasks y cerrarlas |
| `admin` | Responsable de Linky | Lo de un líder con todas las personas, más crear, desactivar y desbloquear cuentas, asignar roles, poner contraseñas nuevas y consultar auditoría y accesos a secretos |

El equipo de un líder son las personas que el admin le pone «A cargo de» y, en Azure, lo que lleva su etiqueta. Detalle en
[ROLES-Y-PERMISOS.md](ROLES-Y-PERMISOS.md).

Las automatizaciones siguen el mismo rol: un usuario arma flujos sobre lo suyo (avisos, pasos de Azure en sus HU y Tasks,
su pestaña del plan); un líder, también sobre su equipo, crear y clonar HU, cerrar, atender solicitudes y escribirle a todo el
equipo. Lo que el rol no permite no se guarda ([qué puede cada rol](ROLES-Y-PERMISOS.md#automatizaciones)).

Ningún rol puede leer conversaciones, memoria, adjuntos, mensajes entre personas ni tokens de otra persona, ni aprobar en su nombre: están
cifrados con claves por persona. Un admin no puede cambiar su propio rol ni desactivarse. Detalle y política de
aprobación: [ROLES-Y-PERMISOS.md](ROLES-Y-PERMISOS.md). Conviene dos admins, para no depender de una sola persona.

## Secretos y clave maestra

| Qué | Dónde |
|---|---|
| Clave maestra (32 bytes) | `.secrets/master.key`; la crea la instalación una sola vez, con permisos `0600`, sin imprimirla |
| Clave del proveedor de IA | `.secrets/ai.key` (por entorno); las del panel, cifradas en la base |
| Contraseñas de PostgreSQL | `.secrets/postgres-admin.password`, `.secrets/postgres.password` |
| Secreto de la aplicación de Google | `.secrets/google.secret` |
| Certificado del área | `.secrets/tls/` |
| PAT, sesión de Ripor y permiso de Google (o dirección iCal) de cada persona | Bóveda cifrada por persona, dentro del volumen `linky-servidor_linky-data` |
| Llave del puente de Google de cada persona | En las propiedades de esa persona en Apps Script; en la base, solo su huella |
| Enlaces de Google Chat | En la base, cifrados por persona |
| Cuenta del área para Google Chat | Cliente OAuth y permiso (token de actualización) en la base, cifrados con la clave maestra; en el equipo de una persona sin cliente OAuth, el perfil del navegador en `cuenta-area/` |

Reglas:

- **No cambies ni pierdas `master.key`.** Cambiarla deja ilegibles los datos cifrados; un respaldo sin ella no se
  puede leer. Guárdala aparte de los respaldos, en un lugar con acceso restringido ([DATOS-SENSIBLES.md](DATOS-SENSIBLES.md#claves)).
  `./servidor.sh revisar` y `estado` dicen dónde está, su huella (para comprobar la copia con `sha256sum`) y marcan
  si queda en la misma carpeta que los respaldos o las copias de la base.
- **Linky comprueba la clave al arrancar.** La base guarda un testigo cifrado con su clave: si falta la clave o llega
  otra, la web no arranca y el log dice cómo ponerla (`LINKY_WEB_MASTER_KEY_FILE=<archivo>` o `LINKY_WEB_MASTER_KEY`).
  Nunca crea una clave nueva sobre una base con datos cifrados.
- **Filas que no abren** (datos cifrados con otra clave): las listas las omiten y el log las cuenta una vez. Para
  verlas por tabla y persona, `./servidor.sh ilegibles` (en seco); para borrarlas tras un respaldo, `./servidor.sh ilegibles --si`.
  Una conexión cuya credencial no abre (proveedor de IA, Google, enlace de Chat, PAT o sesión de la bóveda) aparece
  como sin conectar: se vuelve a conectar y se reemplaza.
- **Si la clave original se perdió**, lo cifrado con ella no se recupera: `./servidor.sh ilegibles --adoptar-clave --si`
  respalda, borra lo que no abre y deja la clave actual como la de la base. En el equipo de una persona, lo mismo con
  `npm run web:mantenimiento -- ilegibles …`.
- `.secrets/` está fuera de git. No copies su contenido a chats, tickets ni correos.
- Cada lectura, escritura y borrado de un secreto queda registrado sin su valor: **Personas → Secretos** en la web, o
  `npm run linky -- secrets audit` fuera de ella.
- Si una persona pega un token en un chat o se filtra uno, que lo reemplace: nuevo PAT y **Conectores → Azure DevOps**.
  Con la dirección iCal, que la restablezca en Google Calendar y conecte la nueva en **Conectores → Google**.
- Secretos fuera de `.secrets/`: `LINKY_SECRETS_DIR` cambia la carpeta (va en el entorno de la terminal, porque
  la instalación la lee ahí).

## Actualizaciones

```bash
./servidor.sh actualizar    # respalda, compila la versión nueva y la pone en marcha
./servidor.sh estado        # servicios, versión, clave maestra y respaldos
./servidor.sh volver --si   # vuelve a la versión anterior y a su base
```

- Sin compilar en el servidor: en otro equipo con Docker y esta misma versión, `./servidor.sh empacar linky.tar.gz`; copia el
  archivo al servidor y corre `./servidor.sh actualizar --imagenes linky.tar.gz`. `instalar` también lo acepta. El archivo debe
  ser de la versión a la que se actualiza; si no, no cambia nada.
- `actualizar` prepara las imágenes con Linky en marcha: si la versión nueva no compila, nadie lo nota. Si arranca mal, vuelve sola a
  la anterior con la copia de la base que hizo justo antes.
- `volver` descarta lo registrado en Linky desde la actualización; por eso exige `--si`. No toca Azure ni Ripor. La base
  descartada queda como `linky_descartada` hasta la siguiente actualización.
- Las copias van en `.copias-servidor/` (las tres últimas). No reemplazan a los [respaldos](#respaldos).
- Las migraciones de la base se aplican solas al arrancar, cada una en su transacción. Una migración ya aplicada no
  se edita; si la base está en una versión más nueva que el código, la web no arranca ([migraciones](../web/README.md#migraciones)).
- Lo que va cifrado lo pone al día Linky al arrancar. Así pasan al modelo de pasos con su grafo para el lienzo (nodos,
  ramas Sí/No y aristas) las automatizaciones y plantillas de modelos anteriores: la columna `modelo` dice en cuál está cada
  una y la auditoría registra `automation.upgraded`. No hay que hacer nada; mientras tanto se leen igual.
- Corre la [verificación de seguridad](#verificación-de-seguridad) después de actualizar.
- `npm run test:regresion` comprueba el registro del día de punta a punta (CLI, MCP y web) contra Azure y Ripor
  simulados: no toca los datos reales.
- Las personas que usan Linky en su equipo ven el aviso en `doctor` («Hay N cambio(s) nuevo(s) de Linky») y actualizan
  con `git pull && npm install`.
- Imágenes: se revisan con Trivy ([web/README.md](../web/README.md#operar)).

## Verificación de seguridad

```bash
npm run security           # dependencias, secretos en el repo, accesos por rol, cifrado, sesiones y límites
npm run security -- --pg   # además, las pruebas de la web contra PostgreSQL real (levanta su contenedor)
```

Sale con código 1 si algún paso falla y resume cada paso al final. Córrela después de cada actualización y antes de
dar acceso a más personas. Qué cubre: [CONTRIBUTING.md](../CONTRIBUTING.md#seguridad). Complementa con:

- `npm run scan`: busca secretos en el repo (también corre en el pre-commit).
- Revisar **Personas → Ingresos** (intentos fallidos y desde dónde) y **Auditoría** (bloqueos, accesos denegados y acciones de admin).
- Confirmar que solo `proxy` publica puertos y que lo hace en `LINKY_SERVER_IP` (`npm run servidor:ps`).

## Uso del asistente

En **Inteligencia artificial**, debajo del consumo:

- **Topes de uso:** tokens por persona y día (3.000.000 por defecto; 0, sin tope), llamadas por mensaje, tokens por respuesta, texto de
  adjuntos, caracteres por llamada, segundos por video, segundos por audio y segundos que se transcriben. Rigen desde el siguiente mensaje. A cada persona se le avisa al 80 % de su día; al llegar
  al tope el asistente para y los paneles siguen funcionando.
- **Lo que se frenó:** quién, cuándo, por qué y dónde, sin el texto. «Siguió sin revisar» quiere decir que el proveedor no contestó la
  revisión: si se repite, prueba su llave.

## Incorporación de las personas

**Personas → Incorporación** muestra, arriba, cuántas personas tienen la incorporación completa y, abajo, una fila por
persona activa: Azure DevOps, Google, Ripor y Chat (opcional) conectados o no, si ya hizo su primer registro, si recibe
recordatorios y el siguiente paso. Una persona está completa con su cuenta activa, Azure (con su configuración inicial),
Google y Ripor conectados, el primer registro hecho y los recordatorios activos. El primer registro es haber aprobado
alguna escritura o tener historial de recordatorios. Las herramientas se leen con el diagnóstico de cada persona
(**Actualizar** lo repite); solo ves estados, nunca tokens, sesiones ni el contenido de sus registros. Cada consulta
queda en **Personas → Auditoría**.

## Recordatorios del registro diario

El servidor revisa a cada persona a la hora que ella eligió (por defecto 18:00, hora de Colombia, solo días laborables) con
sus propios conectores de Ripor y Azure, y le deja un aviso dentro de la web. Es solo lectura: no escribe en Azure ni en
Ripor ni envía mensajes fuera de la web. `LINKY_WEB_RECORDATORIOS=0` apaga la revisión programada; cada persona sigue
pudiendo pedirla con **Revisar ahora**. En **Personas → Registro diario** ves, por persona, cuántos días tiene pendientes
y cuáles, sin el contenido de sus registros.

## Informe de horas del área

En **Informe de horas → Área** ves una fila por persona activa y día del sprint: horas completadas en Azure, horas en
Ripor y la jornada, con los días descuadrados resaltados. **Exportar CSV** lo descarga para Excel. Cada persona se lee
con sus propios conectores; el informe no escribe en Azure ni en Ripor y cada consulta o exportación queda en
**Personas → Auditoría**. Las reglas del área sobre el sprint las revisa cada persona con **¿cumplo las reglas del
área?** ([manual](MANUAL-DE-USO.md#reglas-del-área-en-azure)).

## Respaldos

El servidor respalda solo la base y los adjuntos cada `LINKY_WEB_RESPALDO_CADA_H` horas (24), verifica cada respaldo con
una prueba de restauración aparte y conserva los `LINKY_WEB_RESPALDO_RETENER` más recientes (7). Lo cifrado sigue
cifrado en el respaldo.

```bash
npm run servidor:respaldos -- lista    # respaldos guardados
npm run servidor:respaldos -- ahora    # respaldo y prueba de restauración
```

En la web, **Personas → Plataforma** tiene **Respaldar ahora** y **Probar el último respaldo**. Restaurar, paso a paso:
[web/README.md](../web/README.md#respaldos-y-restauración). Retención y cifrado:
[DATOS-SENSIBLES.md](DATOS-SENSIBLES.md#respaldos).

| Volumen | Contenido |
|---|---|
| `linky-servidor_linky-pg-data` | Base PostgreSQL |
| `linky-servidor_linky-data` | Adjuntos cifrados y espacios de cada persona |
| `linky-servidor_linky-respaldos` | Respaldos automáticos; con `LINKY_RESPALDOS_DIR` van a una carpeta de otro disco |
| `linky-servidor_proxy-data` | CA interna y certificados emitidos |

La clave maestra se respalda aparte y nunca junto con los datos: si respaldas la carpeta de Linky entera, excluye
`.secrets/` (ahí está la clave, junto a las copias de la base de `.copias-servidor/`).

## Monitoreo

| Qué | Cómo |
|---|---|
| Estado y salud de los servicios | `./servidor.sh estado` |
| La web y la base responden | `GET https://<LINKY_SERVER_NAME>/api/health` devuelve `{"ok":true,"base":"ok"}` (o 503) |
| Base, discos, respaldos y errores recientes | **Personas → Plataforma**, con sus alertas |
| Logs de un servicio | `docker compose --env-file .env.servidor -f compose.servidor.yml logs --tail 200 linky-web` (o `proxy`, `postgres`) |
| Uso de la plataforma | **Personas → Auditoría** y **Secretos** |
| Incorporación de cada persona | **Personas → Incorporación** |
| Registro al día del área | **Personas → Registro diario** (días pendientes) e **Informe de horas → Área** (horas por día) |
| Respuestas 429 | Una persona o IP superó el límite de peticiones ([límites](../web/README.md#cuentas-y-acceso)) |

**Personas → Plataforma** alerta cuando la base no responde, un respaldo o su prueba de restauración falla, el disco
pasa de `LINKY_WEB_DISCO_ALERTA_PCT` (85 %) o del 95 %, el respaldo se atrasa o hay errores repetidos. Las alertas se ven
en el panel y, si `LINKY_WEB_ALERTAS_CHAT_WEBHOOK` tiene el webhook de un espacio de Google Chat, también allí: cada alerta
nueva se avisa una vez y, al resolverse, llega un mensaje de «resuelta». Si el aviso falla, el panel muestra la alerta
**No se pudo avisar por Google Chat**. Tabla completa: [web/README.md](../web/README.md#panel-de-administración).

Para el webhook: en el espacio de Chat, **Aplicaciones e integraciones → Webhooks**, crea uno y pega su dirección en
`.env.servidor`; luego `./servidor.sh instalar`. La dirección es un secreto: no se muestra en el panel ni en la API.

Los logs no llevan contraseñas, tokens ni contenido de conversaciones.

Revisa a diario **Personas → Plataforma**; cada semana, la auditoría y el espacio de los volúmenes (`docker system df -v`).
