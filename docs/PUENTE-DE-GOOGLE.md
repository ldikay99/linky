# Puente de Google y conexión de Ripor en el servidor

Cómo un servidor de Linky para muchas personas usa Calendar, Gmail, Hojas de cálculo, Google Chat y Ripor sin abrir un
navegador ni crear un proyecto de Google Cloud.

| Servicio | Cómo | Quién hace qué |
|---|---|---|
| Calendar, Gmail (leer asunto, personas, hora y etiquetas; enviar lo permitido), Hojas, Excel y archivos de Drive | Puente de Linky: un Apps Script que corre como cada persona | El responsable lo publica una vez; cada quien pulsa **Conectar Google** y acepta |
| Solo Calendar | Dirección secreta iCal | Cada quien la pega |
| Google Chat | Enlace entrante (webhook) del espacio; solo envía, también en un hilo | El líder lo pega una vez para su equipo, o cada quien el suyo |
| Leer el espacio de Google Chat y responder en sus hilos | Cuenta del área por la Google Chat API (OAuth de usuario, cliente de un proyecto de Google Cloud de la empresa) | El admin pone el cliente OAuth y un admin o líder conecta la cuenta una vez ([guía](GUIA-DE-ADMINISTRACION.md#cuenta-del-área-para-google-chat)) |
| Ripor | Un botón de un solo uso en la barra de favoritos | Cada quien lo arrastra y lo pulsa en ripor.co |

Si «Continuar con Google» (OAuth) está configurado, tiene prioridad sobre el puente.

El puente lee solo la cuenta con la que la persona entra a Linky. Si trabaja con otra cuenta de Google, en **Conectores › Google › Agregar otra cuenta
de Google** suma su calendario con la dirección secreta iCal (o, si está configurado, con «Continuar con Google», que trae también sus correos).

## Dos maneras, según a dónde llega Google

La persona no elige nada: pulsa **Conectar Google** y el puente prueba si Google alcanza a Linky.

| | Directo | Por el navegador |
|---|---|---|
| Cuándo | Linky está publicada en internet con `https` | Linky se abre por un túnel o solo en la red interna (`linky.localhost`, `.local`, una IP privada) o Google no logra llegar |
| Cómo viajan los datos | El puente llama a Linky cada minuto | La página del puente, abierta por Linky en el navegador de la persona, le pasa los datos con `postMessage` |
| Se actualiza | Siempre | Mientras la persona tiene Linky abierta |

Por el navegador, la primera vez se abre una pestaña de Google para aceptar los permisos. Después Linky usa un marco oculto y
la pestaña avisa que ya se puede cerrar; si ese navegador no lo permite (cookies de terceros bloqueadas, varias cuentas de Google, sesión vencida), se queda con la
pestaña y lo dice. Si se cierra, el botón **Actualizar Google** la abre otra vez.

## Publicar el puente (una vez)

Lo hace una sola persona, con rol admin en Linky, en unos 10 minutos. Los demás solo pulsan **Conectar Google**.

Antes de empezar, abre dos pestañas: en una, Linky en **Personas → Plataforma → Puente de Google**, que trae los botones para copiar
el código con la dirección de esa Linky; en la otra, `script.google.com` con tu cuenta de la empresa (revisa la foto de arriba a la
derecha; si tienes varias cuentas abiertas, usa una ventana de incógnito).

1. **Crea el proyecto.** En `script.google.com` pulsa **Nuevo proyecto**. Arriba a la izquierda pulsa «Proyecto sin título», escribe
   `Puente de Linky` y pulsa **Cambiar nombre**.
2. **Pega el código.** Se ve un archivo, `Código.gs`, con unas líneas. Haz clic dentro, selecciona todo (`Ctrl` + `A`) y bórralo. En Linky
   pulsa **Copiar Puente.gs**, vuelve y pega (`Ctrl` + `V`). Guarda con `Ctrl` + `S`.
3. **Muestra el segundo archivo.** A la izquierda pulsa el engranaje, **Configuración del proyecto**, y marca **Mostrar el archivo de
   manifiesto «appsscript.json» en el editor**.
4. **Pega el segundo archivo.** A la izquierda pulsa **Editor** (`< >`) y abre `appsscript.json`. Borra todo, en Linky pulsa **Copiar
   appsscript.json**, pega y guarda con `Ctrl` + `S`.
5. **Solo si Linky lo pide: comparte.** Si el panel de Linky muestra este paso, pulsa **Compartir** (arriba a la derecha) y en «Acceso
   general» elige tu empresa como **Lector**. Si no aparece en el panel, sáltalo.
6. **Publica.** Arriba a la derecha pulsa **Implementar → Nueva implementación**. Junto a «Selecciona el tipo» pulsa el engranaje y elige
   **Aplicación web**. Deja lo que ya viene: ejecutar como **Usuario que accede a la aplicación web**, y acceso para **Cualquier usuario de**
   tu empresa. Pulsa **Implementar**.
7. **Autoriza, si lo pide.** Pulsa **Autorizar acceso**, elige tu cuenta de la empresa, marca todas las casillas y pulsa **Continuar**.
8. **Lleva la dirección a Linky.** Copia la **URL** de «Aplicación web», que termina en `/exec`. En Linky pégala en **Dirección de la
   aplicación web** y pulsa **Guardar**. Debe decir «Publicado».
9. **Pruébalo.** En **Conectores → Google** pulsa **Conectar Google**, acepta y espera a que diga «Conectado».

Si algo no sale:

| Qué ves | Qué hacer |
|---|---|
| Google dice que no tienes permiso o que el administrador lo bloqueó | Tu cuenta no puede publicar aplicaciones web: pide a quien administra Google en la empresa que permita Apps Script |
| En el paso 6 solo aparece «Solo yo» o «Cualquiera» | El proyecto quedó en una cuenta personal: empieza de nuevo con la de la empresa |
| Al guardar `appsscript.json`, un error | Quedó algo del texto anterior: borra todo y pega otra vez |
| Linky dice «Pega la dirección de la aplicación web…» | Copiaste la de «Biblioteca» o la del editor: la correcta termina en `/exec` |

**Una versión nueva.** Pega otra vez los dos archivos en el mismo proyecto y usa **Implementar → Administrar implementaciones → lápiz →
Versión: Nueva versión → Implementar**: la dirección no cambia. Si cambia la dirección de Linky, el panel avisa y se hace esto mismo,
porque el puente solo habla con la dirección que trae. Quien no vea la mejora pulsa **Volver a conectar Google**.

### Permisos que pide

| Permiso | Para qué |
|---|---|
| `calendar.readonly` | Leer los eventos |
| `gmail.metadata` | Asunto, remitente, destinatarios, hora y etiquetas. Google no entrega el cuerpo ni los adjuntos con este permiso |
| `gmail.send` | Enviar el correo que la persona permitió (versión 5). No lee nada |
| `spreadsheets` | Leer y escribir las hojas que la persona vincula |
| `drive` | Bajar y subir un Excel (.xlsx) que la persona vincula, como versión nueva del mismo archivo; y, desde la versión 5, lo que permite en Drive (copiar, mover, renombrar, compartir, subir, crear carpetas) y la versión de lo que vigila una automatización. Solo se toca lo que la persona nombró |
| `documents` | Cambiar los textos de una copia de una plantilla de Docs (versión 5). La plantilla no se toca |
| `script.external_request` | Solo en directo: hablar con Linky; `urlFetchWhitelist` solo deja su dirección |
| `script.scriptapp` | Solo en directo: programar la vuelta de cada minuto |
| `userinfo.email` | Comprobar que la cuenta de Google es la de Linky |

El servicio avanzado de Drive (`Drive`, v3) sube el Excel sin salir a internet por `UrlFetchApp`. Si el servicio avanzado de Calendar no está disponible, el puente usa `CalendarApp` con el mismo permiso. Si el de Gmail no lo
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
  L->>G: abre la página con el código y la saluda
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
  dirección, de la misma ventana y con su código: un sitio que la abra o la incruste no recibe nada ni puede ordenar nada. Linky solo
  escucha a páginas de Apps Script que abrió ella misma y les responde a esa ventana y a esa dirección.
- **Google no puede tocar la ventana de Linky.** La pestaña se abre sin vínculo hacia ella (`opener` en `null`) y Linky saluda primero,
  con un mensaje vacío; el marco oculto lleva `sandbox` sin permiso de navegación. Ni la página de Google ni el sitio al que esa pestaña
  vaya después pueden leer Linky ni mandarla a otra dirección.
- **Lo que trae el navegador es dato de la persona, no prueba.** El servidor lo valida igual, y en las hojas conserva la vista previa,
  la aprobación, la huella de cada fila, el deshacer y lo que queda sin confirmar.
- **Cabeceras.** Solo la página de Linky responde `Cross-Origin-Opener-Policy: same-origin-allow-popups` (el resto, `same-origin`): sin eso
  no podría saludar a la pestaña que abre. Quien abra Linky desde otro sitio sigue sin conservar su ventana. `frame-src` admite
  `https://script.google.com`.
- **Linky nunca llama al puente**, así que no se publica para «cualquiera».
- **Linky decide qué se hace**, de una lista fija (`hacer_` en `Puente.gs`): cambiar cada cuánto se lee algo no obliga a publicar
  otra vez.
- **Lo que se lee:** el calendario de 21 días atrás a 7 adelante dos veces al día; lo de hoy y los correos de hoy cada 10
  minutos; en directo, fuera de horas de trabajo, cada hora. Con automatizaciones «cuando cambie una hoja o un archivo», la versión de
  cada uno (y lo reciente de una carpeta) cada 5 minutos, o cada 30 fuera de horas. Un día más viejo se pide cuando hace falta y llega en un minuto.
- **Descanso, solo en directo.** De 20:00 a 6:00 y en fin de semana el puente pregunta cada tres minutos. Lo que se pide entonces (un día o
  una hoja) espera esa vuelta, y desde ahí se responde igual de rápido que en horario. Por el navegador no hay descanso.
- **Una herramienta espera a Google a lo más la mitad de su tiempo.** Si no llega, sigue con lo que ya trajo el puente y lo dice;
  guardar el perfil y lo demás que no lee Google nunca lo espera.
- **Mientras alguien usa una hoja**, el puente pregunta cada 4 segundos (hasta una hora al día por persona).
- **Cada persona tiene su límite:** 90 vueltas por minuto. Aunque todas lleguen desde las mismas direcciones de Google, las de una no gastan las de otra.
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
| Formatos, pestañas y fórmulas | Se conservan. Cambian solo si la persona lo pide o si la fila nueva los necesita, y la tarjeta lo dice |

### Agregar, borrar y dar formato

En una hoja de Google (versión 7 del puente) o en un Excel en Drive. Agregar y borrar filas pide permiso en cualquier modo.

| Qué | Cómo |
|---|---|
| Filas nuevas | Cada una toma el formato y las fórmulas de la fila que más se le parece (un hito, de otro hito; una tarea, de otra tarea), nunca de la de totales. La suma de cada grupo cuenta solo lo suyo |
| Colores de estado | Salen del formato condicional de la hoja y de cómo están pintadas las demás filas. Al cambiar el código cambia el color |
| Códigos como «1.23» | Quedan como texto si las demás filas los tienen así |
| Borrar filas | La tarjeta dice qué trae cada una. No borra los títulos. Se recupera en el **Historial de versiones** de Drive |
| Lo que ya venía mal | Dice qué suma se pasa de su grupo o qué total no llega hasta abajo |

En una hoja de Google, el formato y el borrado van de último, con los valores ya comprobados. Si Google falla en ese punto, el cambio queda
«Sin confirmar» y la persona mira la hoja.

### Plan de trabajo del área

La hoja del plan (de Google o un Excel en Drive) tiene una pestaña por persona ([manual](MANUAL-DE-USO.md#plan-de-trabajo-del-área)).
Dos cosas más que en una hoja cualquiera, con la versión 4 del puente:

| Qué | Quién | Cómo |
|---|---|---|
| Crear (copia de la pestaña modelo), renombrar o borrar una pestaña | Solo el líder, en su hoja del plan | Bajo el candado común. Comprueba que la pestaña se llame como se vio. En un Excel, el libro nuevo se compara con el anterior: solo cambió esa pestaña; si no, no se sube, y si en Drive quedó otra cosa, se restaura |
| Filas nuevas en la pestaña de la persona | Su Linky, con su permiso | Las filas de la vista previa (la de antes, la de después y la que da el formato) deben seguir iguales. Se insertan de abajo hacia arriba con el formato y las fórmulas de su fila modelo, y las sumas que terminan justo antes crecen (las de un Hito nuevo no entran en las del Hito de arriba). Si una fila no queda como se aprobó, se quitan y las celdas vuelven a como estaban |

Un puente de una versión anterior no inserta filas ni toca pestañas: Linky no lo intenta y pide publicar la versión nueva.

### Archivos de Drive en el chat (versión 6)

- **Buscar** por nombre o por ruta (`Carpeta\Subcarpeta\archivo.docx`), también en subcarpetas y sin importar tildes, mayúsculas ni palabras
  como «de»; si ninguno calza, trae los más parecidos. «Mi unidad» sirve de lugar para buscar, subir y crear carpetas.
- **Traer** un archivo a la conversación para leerlo y cambiarlo. Un Doc o una presentación de Google llega en PDF; una hoja de
  Google, como Excel con los valores de cada pestaña, sin fórmulas ni formato (hasta 300 000 celdas: si no cabe, se recortan las
  pestañas más grandes y Linky lo dice).
- **Reemplazar** el mismo archivo (enlace y permisos iguales; Drive guarda la versión anterior), solo si sigue como se trajo. En
  cualquier modo de permiso pregunta si el archivo no se trajo a la conversación o si lo puede ver gente de fuera de la empresa.
  Lo mismo al subir, copiar o mover a una carpeta que ve gente de fuera.
  El contenido de un documento de Google no se reemplaza: la versión nueva se sube aparte.

### Drive y correo (versión 5)

Las automatizaciones y el chat crean, copian, mueven, renombran, comparten y suben en el Drive de la persona, y envían correos desde su
Gmail ([manual](MANUAL-DE-USO.md#automatizaciones)). Linky muestra antes los nombres reales y lo que se sube; el script hace solo lo
permitido.

| Garantía | Cómo |
|---|---|
| Sin duplicar | Lo que crea o sube lleva la clave de la orden (`appProperties`); un correo, en la cabecera `X-Linky-Clave`. Si la misma orden llega otra vez (una respuesta perdida, o la misma automatización el mismo día), el script devuelve lo que ya hizo |
| No pisa a nadie | Mover solo si el archivo sigue en las carpetas que se vieron; renombrar solo si se sigue llamando igual |
| Lo que se mostró | El documento (informe o evidencia) se arma en la vista previa y viaja con su md5: si llega distinto, no se sube ni se envía |
| Solo lee el correo | `gmail.metadata` para leer; `gmail.send` solo envía. Con «Enviar como», Gmail usa la dirección del área solo si la persona la tiene en «Enviar como»; si no, sale con la suya y Linky lo dice |
| Una respuesta que no llega | Queda «No se supo si quedó» con dónde mirar; repetirla no duplica |
| Por rol | Compartir y escribir fuera del equipo, el informe del equipo y «Enviar como» los revisa el servidor antes de pedir nada |

Con un puente de una versión anterior, Linky no lo intenta y pide publicar la versión nueva: quien administra pega otra vez los dos
archivos y publica una versión nueva (ver **Una versión nueva** arriba), y cada persona pulsa **Volver a conectar Google** y acepta los
permisos nuevos (`gmail.send` y `documents`).

### Propio, compartido o de solo lectura

Linky mira qué puede hacer la persona con cada archivo antes de proponer un cambio; manda el permiso que tiene en Google.

| El archivo | Qué hace Linky |
|---|---|
| Es de la persona | Lo cambia según su modo de permiso |
| Se lo compartieron con edición, o está en una unidad compartida | La tarjeta dice de quién es. Reemplazarlo, moverlo, renombrarlo o compartirlo pregunta en cualquier modo; igual una hoja que llegó por su enlace en el chat |
| Se lo compartieron de solo lectura | Lo lee. No muestra tarjeta: dice de quién es y ofrece una copia o pedir acceso |
| Una hoja con celdas protegidas | Dice cuáles no puede cambiar; las libres, sí |

En el chat basta el enlace de una hoja o de un Excel: no hace falta vincularlo antes en Conectores.

### Excel guardado en Drive

Un `.xlsx` en Drive (enlace con `rtpof=true` o de `drive.google.com`) se vincula igual y se edita **en su sitio**: el mismo archivo, con
su id, sus permisos de compartido y su historial de versiones. Cada cambio queda como una versión nueva del archivo, con formato,
colores, combinadas, formatos condicionales, validaciones y fórmulas intactos. Lo hace el editor de Excel de Linky, en el hilo aislado.

```mermaid
sequenceDiagram
  participant L as Linky
  participant G as Puente (como la persona)
  participant D as Drive
  L->>G: bajar (con el md5 que ya tiene)
  G->>D: versión y archivo
  G-->>L: md5 y archivo, o «sin cambios»
  L->>L: ¿mismo md5 que la vista previa y cada celda como se vio? cambia solo lo aprobado y compara el libro entero
  L->>G: subir (archivo nuevo y md5 que debe tener Drive)
  G->>D: bajo el candado: si el md5 sigue igual, versión nueva; luego la baja otra vez
  G-->>L: lo que quedó en Drive
  L->>L: compara con la versión anterior, celda por celda en todas las pestañas
  opt cambió algo más o falta algo
    L->>G: restaurar la versión anterior, si lo último sigue siendo lo de Linky
  end
```

| Garantía | Cómo |
|---|---|
| Solo lo que se vio | Al aplicar se baja el archivo actual: si su md5 no es el de la vista previa (alguien lo guardó, aunque sea en otra parte) o una celda, una fila o lo que se pidió comprobar (`verificar`, como la fila de la Task) no dice lo esperado, no se edita y se dice quién lo guardó y qué cambió. Se prepara otra vez |
| No pisa a nadie | El script sube solo si Drive sigue teniendo el mismo md5, bajo el candado común del script |
| Solo lo aprobado | Antes de subir y otra vez con lo que quedó en Drive, se compara el libro entero con el anterior: valores y fórmulas de todas las pestañas, pestañas y combinadas. Las fórmulas que solo dan otro resultado no cuentan |
| Si algo no cuadra, como estaba | Si en Drive cambió algo más o falta algo, se sube otra vez la versión anterior. Si otra persona guardó después, no se restaura: queda «Sin confirmar» con lo que se vio |
| Evidencia | **Últimos cambios** y la respuesta en el chat dicen qué celdas cambiaron en Drive, con su antes y después |
| Una respuesta perdida | Se mira, sin escribir, qué md5 tiene Drive: el de antes (no subió), el de Linky (subió) o «Sin confirmar» |

Con el archivo abierto en Excel o en Drive por otras personas: si alguien guarda entre la vista previa y el permiso, el cambio se
detiene y se prepara otra vez; lo que tengan abierto sin guardar no se ve hasta que lo guardan. El archivo viaja completo en cada
cambio: hasta 10 MB. Las fórmulas que Linky no sabe calcular toman su valor al abrir el archivo en Excel.

## Google Chat

En el espacio: **Apps e integraciones → Webhooks → Agregar**. El enlace se pega en **Conectores → Google Chat**; el líder puede
marcarlo para su equipo. El mensaje lleva el nombre de la persona y pasa por la misma vista previa y aprobación. Una
automatización puede abrir o seguir un hilo con una clave (`threadKey`, p. ej. el de cada persona en la revisión del día). Con
el enlace, Linky no lee el espacio: si no supo si un mensaje llegó, la persona mira y lo dice antes de repetirlo.

La **cuenta del área** lee el espacio por la Google Chat API (`spaces.messages.list`, del más nuevo al más viejo, y el primer
mensaje de cada hilo con respuestas): cada mensaje con su hilo, su autor, sus menciones y si es respuesta. Chat da ids
(`users/…`), no correos: Linky resuelve los de sus personas con su correo (`spaces/…/members/users/{correo}`). Escribe un
mensaje o una respuesta en un hilo (`spaces.messages.create` con `thread.name`), y cada «@Nombre» de una persona de Linky sale
como mención (`<users/…>`); si Google no confirma, queda incierto y no se repite. Una operación a la vez y lo leído sirve un
minuto. En el equipo de una persona y sin cliente OAuth, puede leer con el navegador de Linky.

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
| Hojas | `web/server/puente/sheets.ts`, `web/server/linky/sheetTools.ts`; la forma de la hoja (grupos, totales, colores) en `web/server/puente/filas.ts` |
| Drive y correo: con Google, en las automatizaciones y en el chat | `web/server/puente/drive.ts`, `web/server/work/google.ts`, `web/server/linky/googleTools.ts` |
| Plan del área: qué cambiar en la pestaña de cada persona | `web/server/puente/plan.ts`, `web/shared/plan.ts` |
| Excel en Drive: bajar, comprobar, cambiar, subir y restaurar | `web/server/puente/excel.ts`; el libro celda por celda, `bookGrid` en `web/server/documents/edit/excel.ts` |
| Ripor: botón y sesión viva | `web/server/puente/ripor.ts`, `keepRipor.ts`, `agent/lib/ripor/http/session.ts` |
| Lectura en los comandos | `agent/lib/google/bridge.ts`, `agent/lib/chat/webhook.ts` |
| Cuenta del área: OAuth y Google Chat API; conector | `web/server/work/chatApi.ts`, `web/server/work/areaChat.ts` |
| Google Chat en las automatizaciones: enlace, cuenta del área y su lector | `web/server/work/googleChat.ts`, `web/server/work/areaChat.ts`, `agent/lib/chat/space.ts` |
| Pruebas con Apps Script, Drive y Supabase simulados | `web/tests/puente.test.ts`, `web/tests/excel-drive.test.ts`, `web/tests/plan-area.test.ts`, `web/tests/drive-auto.test.ts`, `web/tests/puente-navegador-ui.test.ts`, `web/tests/ripor-connect.test.ts`, `tests/ripor-session.test.ts` |

## Prueba real

Dos cuentas: un líder y una persona de su equipo. Los pasos 1 a 7 valen para las dos maneras.

1. **Publicar.** Con los pasos de arriba. El panel debe decir cómo se actualizará según la dirección de Linky.
2. **Conectar.** Cada cuenta pulsa **Conectar Google** y acepta. El conector debe decir «Conectado», con Calendar, Gmail y Hojas en
   verde. Por el navegador, en menos de un minuto la pestaña dice «Ya puedes
   cerrar esta pestaña»; si dice que se deje abierta, anotarlo: ese navegador no permite el marco oculto.
3. **Datos.** Pedir en el chat las reuniones y los correos de hoy, y las reuniones de hace 25 días. Comparar con Google.
4. **Otra cuenta.** Pulsar **Conectar Google** y entrar con una cuenta distinta: debe rechazarla.
5. **Hoja.** En una copia de una hoja real del equipo (en español, con fórmulas, estados 0 a 3 con formato condicional y celdas
   combinadas), el líder la vincula y comparte las filas de la persona. Ella pide poner un 3, un texto como `1/2`, `007` y una
   fecha. Revisar que los valores, los colores y las fórmulas queden bien, y deshacer.
6. **Conflicto.** Pedir un cambio y, antes de permitirlo, cambiar esa celda a mano: debe detenerse.
7. **Excel en Drive.** Con una copia de un `.xlsx` real del equipo en Drive: vincularla, pedir un cambio con la fila de una Task
   comprobada, permitirlo y revisar en Drive › Historial de versiones que hay una versión nueva del mismo archivo, con colores,
   condicionales, combinadas y fórmulas. Repetir guardando el archivo desde Excel entre la vista previa y el permiso: debe detenerse.
8. **Drive y correo.** Con la versión 5 publicada y **Volver a conectar Google** en las dos cuentas: la persona usa **Mi informe de horas a
   una carpeta de Drive** con una carpeta de prueba y la corre; permite y revisa el PDF en la carpeta. La corre otra vez: no debe
   quedar un segundo archivo. Crea una copia de un Doc de prueba con un texto cambiado, la comparte con su líder y le envía un correo
   con el enlace. Prueba compartir con un correo de fuera: debe decir que eso lo hace su líder. El líder sube el informe del equipo y
   lo comparte fuera: debe pedir permiso aunque esté en Acceso total. Cambiar a mano una hoja vigilada y ver el aviso en menos de 10
   minutos; enviarse un correo con la etiqueta del filtro y ver que corre una sola vez.
9. **Chat y Ripor.** El líder pega el enlace de un espacio de prueba y la persona envía un mensaje. Arrastrar el botón de Ripor,
   pulsarlo en ripor.co y ver «Conectado»; entrar otra vez a Ripor en el navegador, usar los dos al día siguiente y comprobar que
   ninguno se cerró.
10. **Por el navegador.** Cerrar Linky 20 minutos y abrirla: los datos se ponen al día solos (o con **Actualizar Google**).
11. **En directo.** Desde otra red, `/api/health` responde sin avisos de certificado. Con Linky cerrada, los datos siguen llegando. En
   `script.google.com → Activadores` hay uno, `vuelta`, y al desconectar Google desaparece en dos minutos.
