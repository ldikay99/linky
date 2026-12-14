# Guía de administración

Para quien opera Linky en el servidor del área (rol `admin` y acceso al servidor). El detalle de cada variable y
comando está en [web/README.md](../web/README.md); aquí va el orden y las decisiones. Para el día a día de las
personas: [manual de uso](MANUAL-DE-USO.md); para incidentes: [soporte](SOPORTE.md).

## Contenido

1. [Instalación en el servidor](#instalación-en-el-servidor)
2. [Cuentas](#cuentas)
3. [Roles](#roles)
4. [Secretos y clave maestra](#secretos-y-clave-maestra)
5. [Actualizaciones](#actualizaciones)
6. [Verificación de seguridad](#verificación-de-seguridad)
7. [Incorporación de las personas](#incorporación-de-las-personas)
8. [Recordatorios del registro diario](#recordatorios-del-registro-diario)
9. [Informe de horas del área](#informe-de-horas-del-área)
10. [Respaldos](#respaldos)
11. [Monitoreo](#monitoreo)

## Instalación en el servidor

Linky corre en modo `multi` (cuentas con contraseña, un espacio por persona) con tres servicios de Docker: `proxy`
(Caddy, HTTPS), `linky-web` y `postgres`. Diagrama y controles por capa:
[ARQUITECTURA.md](ARQUITECTURA.md#despliegue-en-el-servidor-del-área).

Requisitos: Docker con Compose, Node.js y git en el servidor, una IP fija en la red interna y un nombre para entrar
(DNS interno o nombre del equipo).

```bash
git clone https://github.com/ldikay99/linky.git
cd linky
cp .env.servidor.example .env.servidor   # nombre, IP, puertos, certificado, proveedor de IA
npm run servidor:up                      # crea los secretos que falten, compila, levanta y espera a que todo esté sano
npm run servidor:ca                      # solo con LINKY_TLS=internal: copia la CA interna a ./linky-ca.crt
npm run servidor:cuentas -- admin --correo persona@empresa.com --nombre "Nombre Apellido"
```

1. **`.env.servidor`**: `LINKY_SERVER_NAME`, `LINKY_SERVER_IP`, `LINKY_HTTPS_PORT`, `LINKY_HTTP_PORT`, `LINKY_TLS` y el
   proveedor de IA (`LINKY_AI_PROVIDER`, `LINKY_AI_MODEL`). La clave del proveedor va en `.secrets/ai.key`, nunca en el
   `.env`. Tabla completa: [web/README.md](../web/README.md#envservidor). Es opcional: los proveedores también se
   conectan después en el panel **Inteligencia artificial**, que manda sobre el `.env` cuando tiene alguno.
2. **Certificado**: con `LINKY_TLS=internal`, instala `linky-ca.crt` en los equipos del área como entidad raíz de
   confianza (Windows, como administrador: `certutil -addstore -f Root linky-ca.crt`, o por directiva de grupo). Con el
   certificado del área (`.secrets/tls/linky.crt` y `linky.key`) no se instala nada.
3. **Firewall**: los puertos se publican solo en `LINKY_SERVER_IP`. En Windows con Docker Desktop el filtro por red lo
   hace el firewall (regla de ejemplo en [web/README.md](../web/README.md#instalar)).
4. **Primera cuenta admin**: el comando anterior imprime una sola vez su contraseña inicial. Entrégasela a esa persona: la cambia al
   entrar.
5. **Comprobar**: `npm run servidor:ps` debe mostrar los tres servicios sanos, y la web abrir en
   `https://<LINKY_SERVER_NAME>`.

Las personas no configuran su IA: el proveedor y la clave los define quien despliega.

## Cuentas

Las cuentas las crea el admin con el correo de la persona como usuario y una contraseña inicial. La persona entra con
ellos y Linky le pide cambiarla antes de hacer cualquier otra cosa; la nueva debe ser distinta de la inicial.

- **Crear una cuenta**: en la web, menú de tu cuenta → **Personas** → nombre, correo, contraseña inicial, rol en Linky
  (**Miembro** o **Admin**), rol de área, «A cargo de» y etiqueta en Azure → **Crear cuenta**; entrega la contraseña
  inicial a la persona.
- **Contraseña nueva** (la olvidó): en **Personas** → **Contraseña nueva**, o
  `npm run servidor:cuentas -- clave --correo <correo>` (genera una al azar y la muestra una vez). Cierra sus sesiones,
  quita el bloqueo y la persona la cambia al entrar.
- **Desbloquear** (5 intentos fallidos por cuenta, 20 por IP): en **Personas**, o
  `npm run servidor:cuentas -- desbloquear --correo <correo>`. El bloqueo también vence solo (1 minuto, y se duplica
  con cada fallo hasta 1 hora).
- **Desactivar** a quien sale del área: en **Personas** (queda como «Desactivada»; **Reactivar** la devuelve).
- **Ver cuentas**: `npm run servidor:cuentas -- lista`.
- **Recuperar el acceso de admin** si nadie puede entrar: `npm run servidor:cuentas -- admin --correo … --nombre …`.

Contraseñas, sesiones y bloqueo: [web/README.md](../web/README.md#cuentas-y-acceso-modo-multi).

<p align="center">
  <img src="assets/web-personas.png" alt="Panel Personas" width="720">
</p>

## Roles

| Rol | Quién | Puede |
|---|---|---|
| `member` | Cada persona del área | Registrar su propio día y gestionar lo suyo |
| `admin` | Responsable de Linky | Lo mismo, más crear, desactivar y desbloquear cuentas, asignar roles, poner contraseñas nuevas y consultar auditoría y accesos a secretos |

Además, cada cuenta tiene un **rol de área** que solo asigna el admin y rige en el servidor: `usuario` (crea y trabaja
sus Tasks bajo HU existentes), `scrum` (crea y cierra HU y Tasks de su equipo y las propias) y `lider` (sus propias HU y
Tasks, cierra las de su equipo). Scrum y líder ven las horas de su equipo, formado por las personas que el admin les
pone «A cargo de» y, en Azure, por lo que lleva su etiqueta. Detalle en [ROLES-Y-PERMISOS.md](ROLES-Y-PERMISOS.md).

Ningún rol puede leer conversaciones, memoria, adjuntos ni tokens de otra persona, ni aprobar en su nombre: están
cifrados con claves por persona. Un admin no puede cambiar su propio rol ni desactivarse. Detalle y política de
aprobación: [ROLES-Y-PERMISOS.md](ROLES-Y-PERMISOS.md). Conviene dos admins, para no depender de una sola persona.

## Secretos y clave maestra

| Qué | Dónde |
|---|---|
| Clave maestra (32 bytes) | `.secrets/master.key`; la crea `servidor:up` una sola vez, con permisos `0600`, sin imprimirla |
| Clave del proveedor de IA | `.secrets/ai.key` (por entorno); las del panel, cifradas en la base |
| Contraseñas de PostgreSQL | `.secrets/postgres-admin.password`, `.secrets/postgres.password` |
| Certificado del área | `.secrets/tls/` |
| PAT, sesión de Ripor y dirección iCal de Calendar de cada persona | Bóveda cifrada por persona, dentro del volumen `linky-servidor_linky-data` |

Reglas:

- **No cambies ni pierdas `master.key`.** Cambiarla deja ilegibles los datos cifrados; un respaldo sin ella no se
  puede leer. Guárdala aparte de los respaldos, en un lugar con acceso restringido ([DATOS-SENSIBLES.md](DATOS-SENSIBLES.md#claves)).
- `.secrets/` está fuera de git. No copies su contenido a chats, tickets ni correos.
- Cada lectura, escritura y borrado de un secreto queda registrado sin su valor: **Personas → Secretos** en la web, o
  `npm run linky -- secrets audit` fuera de ella.
- Si una persona pega un token en un chat o se filtra uno, que lo reemplace: nuevo PAT y **Conectores → Azure DevOps**.
  Con la dirección iCal, que la restablezca en Google Calendar y conecte la nueva en **Conectores → Google**.
- Secretos fuera de `.secrets/`: `LINKY_SECRETS_DIR` cambia la carpeta (va en el entorno de la terminal, porque
  `servidor:up` la lee ahí).

## Actualizaciones

```bash
git pull
npm run servidor:up    # recompila y recrea lo que cambió; espera a que los tres servicios estén sanos
npm run servidor:ps
```

- Las migraciones de la base se aplican solas al arrancar, cada una en su transacción. Una migración ya aplicada no
  se edita; si la base está en una versión más nueva que el código, la web no arranca ([migraciones](../web/README.md#migraciones)).
- Haz un respaldo antes de actualizar ([Respaldos](#respaldos)) y corre la verificación después.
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
- Revisar **Personas → Auditoría**: inicios de sesión fallidos o bloqueados, accesos denegados y acciones de admin.
- Confirmar que solo `proxy` publica puertos y que lo hace en `LINKY_SERVER_IP` (`npm run servidor:ps`).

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

La clave maestra se respalda aparte y nunca junto con los datos.

## Monitoreo

| Qué | Cómo |
|---|---|
| Estado y salud de los servicios | `npm run servidor:ps` |
| La web y la base responden | `GET https://<LINKY_SERVER_NAME>/api/health` devuelve `{"ok":true,"base":"ok"}` (o 503) |
| Base, discos, respaldos y errores recientes | **Personas → Plataforma**, con sus alertas |
| Logs de un servicio | `docker compose --env-file .env.servidor -f compose.servidor.yml logs --tail 200 linky-web` (o `proxy`, `postgres`) |
| Uso de la plataforma | **Personas → Auditoría** y **Secretos** |
| Incorporación de cada persona | **Personas → Incorporación** |
| Registro al día del área | **Personas → Registro diario** (días pendientes) e **Informe de horas → Área** (horas por día) |
| Respuestas 429 | Una persona o IP superó el límite de peticiones ([límites](../web/README.md#cuentas-y-acceso-modo-multi)) |

**Personas → Plataforma** alerta cuando la base no responde, un respaldo o su prueba de restauración falla, el disco
pasa de `LINKY_WEB_DISCO_ALERTA_PCT` (85 %) o del 95 %, el respaldo se atrasa o hay errores repetidos. Las alertas se ven
en el panel y, si `LINKY_WEB_ALERTAS_CHAT_WEBHOOK` tiene el webhook de un espacio de Google Chat, también allí: cada alerta
nueva se avisa una vez y, al resolverse, llega un mensaje de «resuelta». Si el aviso falla, el panel muestra la alerta
**No se pudo avisar por Google Chat**. Tabla completa: [web/README.md](../web/README.md#panel-de-administración).

Para el webhook: en el espacio de Chat, **Aplicaciones e integraciones → Webhooks**, crea uno y pega su dirección en
`.env.servidor`; luego `npm run servidor:up`. La dirección es un secreto: no se muestra en el panel ni en la API.

Los logs no llevan contraseñas, tokens ni contenido de conversaciones.

Revisa a diario **Personas → Plataforma**; cada semana, la auditoría y el espacio de los volúmenes (`docker system df -v`).
