# Puente de Google y conexión de Ripor en el servidor

Cómo un servidor de Linky para muchas personas usa Calendar, Gmail, Hojas de cálculo, Google Chat y Ripor sin abrir un
navegador ni crear un proyecto de Google Cloud.

| Servicio | Cómo | Quién hace qué |
|---|---|---|
| Calendar, Gmail (asunto, personas y hora), Hojas | Puente de Linky: un Apps Script que corre como cada persona | El responsable lo publica una vez; cada quien pulsa **Conectar Google** y acepta |
| Solo Calendar | Dirección secreta iCal | Cada quien la pega |
| Google Chat | Enlace entrante (webhook) del espacio; solo envía | El líder lo pega una vez para su equipo, o cada quien el suyo |
| Ripor | Un botón de un solo uso en la barra de favoritos | Cada quien lo arrastra y lo pulsa en ripor.co |

Si «Continuar con Google» (OAuth) está configurado, tiene prioridad sobre el puente.

## Dos maneras, según a dónde llega Google

La persona no elige nada: pulsa **Conectar Google** y el puente prueba si Google alcanza a Linky.

| | Directo | Por el navegador |
|---|---|---|
| Cuándo | Linky está publicada en internet con `https` | Linky se abre por un túnel o solo en la red interna (`linky.localhost`, `.local`, una IP privada) o Google no logra llegar |
| Cómo viajan los datos | El puente llama a Linky cada minuto | La página del puente, abierta por Linky en el navegador de la persona, le pasa los datos con `postMessage` |
| Se actualiza | Siempre | Mientras la persona tiene Linky abierta |

Por el navegador, la primera vez se abre una pestaña de Google para aceptar los permisos. Después Linky usa un marco oculto y cierra la
pestaña; si ese navegador no lo permite (cookies de terceros bloqueadas, varias cuentas de Google, sesión vencida), se queda con la
pestaña y lo dice. Si se cierra, el botón **Actualizar Google** la abre otra vez.

## Publicar el puente (una vez)

En **Personas → Plataforma → Puente de Google** están los mismos pasos con el código listo para copiar (ya trae la dirección de esa
Linky).

1. En `script.google.com`, con la cuenta de la empresa, crear un proyecto llamado «Puente de Linky».
2. Reemplazar el contenido de `Código.gs` por `Puente.gs`.
3. En **Configuración del proyecto**, marcar «Mostrar el archivo de manifiesto» y reemplazar `appsscript.json`.
4. Solo si Linky está publicada en internet: en **Compartir**, dejar el acceso general de la empresa como **Lector**. Google lo pide
   para que los activadores corran por cada persona; el código es el de este repositorio y no tiene secretos.
5. Guardar e **Implementar → Nueva implementación → Aplicación web**, con lo que ya viene: ejecutar como el usuario que accede;
   acceso para todos en la empresa. Pegar en Linky la dirección que termina en `/exec`.

Una versión nueva se publica en **Implementar → Administrar implementaciones → Editar → Versión nueva**: la dirección no cambia. Quien
no vea la mejora, o si cambian los permisos, pulsa **Volver a conectar Google**. Si cambia la dirección de Linky, el panel lo avisa:
se copian otra vez los dos archivos y se publica una versión nueva, porque el puente solo habla con la dirección que trae.

### Permisos que pide

| Permiso | Para qué |
|---|---|
| `calendar.readonly` | Leer los eventos |
| `gmail.metadata` | Asunto, remitente, destinatarios y hora. Google no entrega el cuerpo ni los adjuntos con este permiso |
| `spreadsheets` | Leer y escribir las hojas que la persona vincula |
| `script.external_request` | Solo en directo: hablar con Linky; `urlFetchWhitelist` solo deja su dirección |
| `script.scriptapp` | Solo en directo: programar la vuelta de cada minuto |
| `userinfo.email` | Comprobar que la cuenta de Google es la de Linky |

Si el servicio avanzado de Calendar no está disponible, el puente usa `CalendarApp` con el mismo permiso. Si el de Gmail no lo
está, se quita de `enabledAdvancedServices` y se cambia `gmail.metadata` por `https://mail.google.com/`, que usa `GmailApp`; el
puente sigue enviando lo mismo.

## Cómo funciona

En directo:

```mermaid
sequenceDiagram
  actor P as Persona
  participant L as Linky
  participant G as Puente (como la persona)
  P->>L: Conectar Google
  L-->>P: abre el puente con un código (un uso, 10 minutos)
  P->>G: acepta los permisos
  G->>L: canje: código + correo de Google
  L->>L: ¿el correo es el de la cuenta?
  L-->>G: llave de la persona (Linky guarda solo su huella)
  loop cada minuto
    G->>L: vuelta: resultados de antes
    L-->>G: qué leer o qué cambio aprobado aplicar
  end
```

Por el navegador:

```mermaid
sequenceDiagram
  participant S as Servidor de Linky
  participant L as Linky en el navegador
  participant G as Página del puente (como la persona)
  L->>S: conectar
  S-->>L: código (un uso, 10 minutos)
  L->>G: abre la página con el código
  G->>L: hola: código y cuenta de Google
  L->>S: código y cuenta, con la sesión de la persona
  S->>S: ¿el código es suyo y el correo es el de su cuenta?
  loop mientras Linky está abierta
    L->>S: resultados de antes
    S-->>L: qué leer o qué cambio aprobado aplicar
    L->>G: postMessage → google.script.run
    G-->>L: resultados
  end
```

- **Solo se hablan Linky y su puente.** La página escribe únicamente a la dirección exacta de Linky y solo obedece mensajes de esa
  dirección, de la ventana que la abrió y con su código: un sitio que la abra o la incruste no recibe nada ni puede ordenar nada.
  Linky solo escucha a páginas de Apps Script que abrió ella misma, y les responde a esa ventana y a esa dirección.
- **Lo que trae el navegador es dato de la persona, no prueba.** El servidor lo valida igual, y en las hojas conserva la vista previa,
  la aprobación, la huella de cada fila, el deshacer y lo que queda sin confirmar.
- Para que las ventanas se hablen, Linky responde `Cross-Origin-Opener-Policy: same-origin-allow-popups` y permite marcos de
  `https://script.google.com`.
- **Linky nunca llama al puente**, así que no se publica para «cualquiera».
- **Linky decide qué se hace**, de una lista fija (`hacer_` en `Puente.gs`): cambiar cada cuánto se lee algo no obliga a publicar
  otra vez.
- **Lo que se lee:** el calendario de 21 días atrás a 7 adelante dos veces al día; lo de hoy y los correos de hoy cada 10
  minutos; en directo, fuera de horas de trabajo, cada hora. Un día más viejo se pide cuando hace falta y llega en un minuto.
- **Mientras alguien usa una hoja**, el puente pregunta cada 4 segundos (hasta una hora al día por persona).
- **Sin señal por 15 minutos**, el conector lo dice con su arreglo (por el navegador: **Actualizar Google**). Un servicio sin permiso aparece por su nombre.
- **Se revoca** al desconectar, al desactivar la cuenta, al cambiar su correo y al borrar los datos: en directo, en la siguiente
  vuelta el puente borra la llave y su activador.

### Cuotas de Google

Por el navegador no se gastan activadores ni llamadas a internet. En directo, estimado por persona y día, contra los límites de una cuenta de Workspace. Cada persona gasta de las suyas: 40 personas no suman.

| Cuota | Límite | Uso |
|---|---|---|
| Tiempo total de activadores | 6 h | 40 min sin hojas; hasta 1 h 40 min con una hora de hojas |
| Llamadas a internet | 100.000 | 1.100 a 2.000 |
| Lecturas de correo | 50.000 | 200 a 600 |
| Duración de una ejecución | 6 min | 1 a 2 s; 50 s con hojas |
| Ejecuciones a la vez, por script | 1.000 | 40 |

## Hojas de cálculo

1. En **Conectores → Google → Hojas de cálculo** se pega el enlace. Linky reconoce pestañas y encabezados.
2. **Equipo** (líder o admin): con quién se comparte cada pestaña, completa o solo las filas donde una columna tiene su nombre.
   La persona también necesita permiso de edición en Google.
3. Se pide en el chat. Linky lee las celdas, muestra antes y después, y escribe con el permiso según el modo de la persona.
4. **Últimos cambios** muestra qué pasó con cada uno y permite deshacerlo.

| Garantía | Cómo |
|---|---|
| Solo lo que le corresponde | El servidor y el puente revisan archivo, pestaña, filas y máximo 200 celdas |
| No pisa el trabajo de otra persona | Compara la huella de cada fila y el valor de cada celda con la vista previa; si algo cambió o la fila se movió, se detiene |
| Dos personas no escriben a la vez | Un candado común del script |
| Queda lo aprobado o nada | Escribe, compara y, si Google guardó otra cosa o rechazó una celda, devuelve lo que había |
| Una respuesta perdida no repite la escritura | Lo entregado sin respuesta se revisa solo leyendo; si no se puede saber, queda «Sin confirmar» y la persona lo dice |
| No se aplica tarde | Lo que Google no recoge en 15 minutos se vence sin escribirse |
| Formatos, pestañas y fórmulas | No los toca. Una fórmula se reemplaza solo si la persona lo pide, y la tarjeta lo avisa |

Un archivo de Excel abierto en Google no se puede editar así: **Archivo → Guardar como hoja de cálculo de Google** y se vincula
la copia.

## Google Chat

En el espacio: **Apps e integraciones → Webhooks → Agregar**. El enlace se pega en **Conectores → Google Chat**; el líder puede
marcarlo para su equipo. El mensaje lleva el nombre de la persona y pasa por la misma vista previa y aprobación. Linky no puede
leer el espacio: si no supo si un mensaje llegó, la persona mira y lo dice antes de repetirlo.

## Ripor

**Conectores → Ripor → Conectar Ripor** crea un botón de un solo uso (10 minutos). Se arrastra a la barra de favoritos y se pulsa
en ripor.co con la sesión iniciada.

- El botón toma solo las cookies `sb-…-auth-token` (la página puede leerlas: `@supabase/ssr` las crea con `httpOnly: false`),
  las envía en el cuerpo de una petición `https` a la dirección exacta de Linky y las borra de ese navegador.
- **Una sesión para cada uno.** Supabase cambia el token de renovación en cada uso y cierra la sesión si uno viejo se repite. Con
  la misma sesión en el navegador y en Linky, uno de los dos cerraría la del otro. Por eso el botón la saca del navegador, sin
  «cerrar sesión» (eso la anularía): la persona vuelve a entrar y recibe otra.
- Si el navegador no deja que una página de internet llame a una dirección de este equipo (aviso de red local de Chrome), el botón usa
  un formulario en otra pestaña, que sí se permite.
- La sesión debe tener el mismo correo que la cuenta de Linky.
- **Se mantiene viva sola:** el servidor la usa una vez al día por persona. Cerca del vencimiento las peticiones van de a una
  entre todos los procesos, el token nuevo se guarda antes de usarlo y una falla no borra el que había. Si vence de verdad, llega
  un aviso.
- **Otra forma:** pegar una petición copiada como cURL desde una ventana de incógnito, que después se cierra sin cerrar sesión.

## Dónde está el código

| Pieza | Archivo |
|---|---|
| Script y manifiesto | `google/puente/` |
| Conexión, vueltas y datos para los comandos | `web/server/puente/puente.ts` |
| Por el navegador: quién abre, quién escucha y las vueltas | `web/client/src/state/googlePage.ts` |
| Hojas | `web/server/puente/sheets.ts`, `web/server/linky/sheetTools.ts` |
| Ripor: botón y sesión viva | `web/server/puente/ripor.ts`, `keepRipor.ts`, `agent/lib/ripor/http/session.ts` |
| Lectura en los comandos | `agent/lib/google/bridge.ts`, `agent/lib/chat/webhook.ts` |
| Pruebas con Apps Script y Supabase simulados | `web/tests/puente.test.ts`, `web/tests/puente-navegador-ui.test.ts`, `web/tests/ripor-connect.test.ts`, `tests/ripor-session.test.ts` |

## Prueba real

Dos cuentas: un líder y una persona de su equipo. Los pasos 1 a 7 valen para las dos maneras.

1. **Publicar.** Con los pasos de arriba. El panel debe decir cómo se actualizará según la dirección de Linky.
2. **Conectar.** Cada cuenta pulsa **Conectar Google** y acepta. El conector debe decir «Conectado», con Calendar, Gmail y Hojas en
   verde. Por el navegador, la pestaña se cierra sola en menos de un minuto; si no, dice que se deje abierta: anotar cuál pasó.
3. **Datos.** Pedir en el chat las reuniones y los correos de hoy, y las reuniones de hace 25 días. Comparar con Google.
4. **Otra cuenta.** Pulsar **Conectar Google** y entrar con una cuenta distinta: debe rechazarla.
5. **Hoja.** En una copia de una hoja real del equipo (en español, con fórmulas, estados 0 a 3 con formato condicional y celdas
   combinadas), el líder la vincula y comparte las filas de la persona. Ella pide poner un 3, un texto como `1/2`, `007` y una
   fecha. Revisar que los valores, los colores y las fórmulas queden bien, y deshacer.
6. **Conflicto.** Pedir un cambio y, antes de permitirlo, cambiar esa celda a mano: debe detenerse.
7. **Chat y Ripor.** El líder pega el enlace de un espacio de prueba y la persona envía un mensaje. Arrastrar el botón de Ripor,
   pulsarlo en ripor.co y ver «Conectado»; entrar otra vez a Ripor en el navegador, usar los dos al día siguiente y comprobar que
   ninguno se cerró.
8. **Por el navegador.** Cerrar Linky 20 minutos y abrirla: los datos se ponen al día solos (o con **Actualizar Google**).
9. **En directo.** Desde otra red, `/api/health` responde sin avisos de certificado. Con Linky cerrada, los datos siguen llegando. En
   `script.google.com → Activadores` hay uno, `vuelta`, y al desconectar Google desaparece en dos minutos.
