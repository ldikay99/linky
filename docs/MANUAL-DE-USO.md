# Manual de uso

Para cualquier persona del área. Si administras el servidor, ve a la [guía de administración](GUIA-DE-ADMINISTRACION.md);
si algo falla, al [procedimiento de soporte](SOPORTE.md).

## Contenido

1. [Qué es Linky](#qué-es-linky)
2. [Primer ingreso](#primer-ingreso)
3. [Conectar Azure, Google y Ripor](#conectar-azure-google-y-ripor)
4. [Registrar tu día por chat](#registrar-tu-día-por-chat)
5. [Adjuntar archivos](#adjuntar-archivos)
6. [Registrar tu día por CLI o MCP](#registrar-tu-día-por-cli-o-mcp)
7. [Aprobar](#aprobar)
8. [Ripor del mes](#ripor-del-mes)
9. [Gestionar Azure](#gestionar-azure)
10. [Informe de horas del sprint](#informe-de-horas-del-sprint)
11. [Documentos](#documentos)
12. [Mensajes](#mensajes)
13. [Automatizaciones](#automatizaciones)
14. [Plan de trabajo del área](#plan-de-trabajo-del-área)
15. [Avisos](#avisos)
16. [Alertas](#alertas)
17. [Reglas del área en Azure](#reglas-del-área-en-azure)
18. [Reglas de la jornada](#reglas-de-la-jornada)
19. [Preguntas frecuentes](#preguntas-frecuentes)

## Qué es Linky

Linky reúne lo que hiciste en el día (Tasks de **Azure DevOps**, reuniones de **Calendar**, correos de **Gmail** y,
si desarrollas, commits y PRs) y lo deja registrado en **Azure DevOps** (horas y estados) y en **Ripor** (reporte
diario). Opcionalmente publica tus mensajes de inicio y cierre de jornada en **Google Chat**.

Tú escribes o dictas lo que necesitas y revisas lo que Linky propone. **Tú decides cuándo te pide permiso para escribir** y Linky
no inventa horas, tareas ni reuniones: si falta información, te pregunta.

Se usa de tres formas, con las mismas reglas:

| Forma | Para quién |
|---|---|
| **Web** (chat en el navegador) | La más simple. En el servidor del área o en tu equipo |
| **CLI** (`npm run linky -- <comando>`) | Quien prefiere la terminal; la salida es JSON |
| **MCP** (tu asistente de IA) | Quien ya trabaja con un asistente que opera Linky por ti |

## Primer ingreso

Usa la web de Linky.

1. No hay registro: quien administra Linky crea tu cuenta y te da tu correo y una contraseña inicial. Al entrar, Linky te
   pide cambiarla: de 8 a 128 caracteres (mínimo 12 para owner y admin), que no sea común ni contenga tu correo o tu nombre.
2. Después entras con **Inicia sesión** usando tu correo y tu contraseña. La sesión dura hasta 7 días o 12 horas sin uso.
3. Entras directo al chat. Abre **Conectores** y conecta tus cuentas; no hay preguntas que responder. Linky saca lo demás de ahí:

| Dato | De dónde sale |
|---|---|
| Proyecto | Donde trabajaste más recientemente en Azure |
| Etiqueta de tus Tasks | La que llevan la mayoría |
| En qué trabajas | Tu proyecto y tus HU |
| Ripor | El proyecto, la tarea y el transporte de tu último día reportado |
| Horario | La jornada: lunes a jueves 8,5 h y viernes 8 h |

Si algo no es así, corrígelo en la tarjeta de donde salió. Lo que cambias queda como lo pusiste: Linky no lo vuelve a tocar.

| Tarjeta | Qué ves y cambias |
|---|---|
| Azure DevOps | **Ver tu proyecto, etiqueta y horario** |
| Google | **Elegir tus reuniones de trabajo**: solo esas cuentan como horas |
| Ripor | **Ver con qué proyecto, tarea y transporte reportas** |

Quién crea HU y cierra Tasks lo define tu rol; si en Azure puedes crear tus HU, actívalo con **Puedo crear HU** (ver
[Crear tus HU](#crear-tus-hu)).

<p align="center">
  <img src="assets/web-perfil.png" alt="Lo que Linky sabe de tu trabajo, en la tarjeta de Azure" width="720">
</p>

## Conectar Azure, Google y Ripor

Abre **Conectores** en la barra lateral. Cada uno muestra su cuenta, el vencimiento del token y cuándo se revisó, y se
refresca (**Revisar**), se actualiza o se desconecta por su lado. Antes de guardar una credencial, Linky comprueba que sirva.

En todas las listas de cuentas (organizaciones de Azure, cuentas de GitHub) cada fila trae sus acciones: **Cambiar token**
(o **Cambiar acceso**), **Hacer principal** (donde hay una principal) y **Desconectar** (con confirmación), y debajo siempre
un botón para **Agregar** otra. Cambiar el token se prueba con el servicio antes de reemplazar el guardado: si falla, el
anterior sigue sirviendo. Una cuenta en «No respondió» sigue guardada: ofrece **Revisar de nuevo** y **Cambiar token**.

| Estado | Qué significa |
|---|---|
| Conectado | Se comprobó y funciona |
| Sesión vencida, Token vencido, Permiso vencido | Hay que conectarlo de nuevo |
| Sin respuesta | El servicio no contestó; tu conexión sigue guardada |
| Elige tu proyecto | Ripor está conectado, pero no tienes un día reportado de dónde tomarlo |
| Sin conectar | Nunca se conectó o lo desconectaste |

<p align="center">
  <img src="assets/web-conectores.png" alt="Panel de conectores" width="720">
</p>

**Azure DevOps** (desde la web)

1. En Azure DevOps: *User settings → Personal access tokens*, nuevo token con **Full access** y **90 días**.
2. En **Conectores → Azure DevOps** pega la dirección de tu organización (`https://dev.azure.com/<org>`) y el token.
   El token se guarda cifrado y no se vuelve a mostrar.
3. Tu perfil se arma solo en unos segundos; no hay que esperarlo.

Para otra organización, **Agregar organización**. Para cambiar el token de una conectada: **Cambiar token** en su fila (ya
trae la organización), pega el nuevo y **Probar y guardar**. **Hacer principal** cambia la organización por defecto sin pegar
el token otra vez; **Desconectar** la quita, y si era la principal pasa a serlo otra.

Linky lee el vencimiento del token del correo que Azure envía al crearlo y te avisa 7 días antes: no lo anotas tú.
Detalle de permisos: [PERMISOS-PAT.md](PERMISOS-PAT.md).

**Google, Ripor y Google Chat**

En tu equipo, el inicio de sesión abre una ventana del navegador de Linky una sola vez. En el servidor del área no
hay ventana; en **Conectores**:

- **Google:** pulsa **Conectar Google**. En la pestaña que se abre elige tu cuenta de la empresa y acepta los permisos con todas
  las casillas marcadas. Linky lee tu calendario, de tus correos solo el asunto, las personas y la hora, y las hojas de cálculo
  que vincules. Según cómo entres a Linky, se actualiza siempre o mientras la tienes abierta: la tarjeta lo dice. Si solo quieres el calendario: *Configuración → tu calendario → Dirección secreta en formato iCal* en Calendar, y
  pégala.
- **Otra cuenta de Google** (si trabajas con dos): con la principal ya conectada, **Agregar otra cuenta de Google**. En tu equipo escribes su
  correo y entras en la ventana que se abre; en el servidor, pegas la dirección secreta de su calendario o usas **Continuar con otra cuenta de
  Google** si aparece. La lista muestra cada cuenta con su estado, y en cada adicional **Actualizar**, **Volver a conectar** y
  **Desconectar**. También puedes preguntarle a Linky qué cuentas tienes o pedirle que desconecte una. De las adicionales Linky solo lee: sus reuniones y correos entran en tu día,
  y la misma reunión en dos calendarios cuenta una vez. Ripor, Google Chat y todo lo que se escribe siguen con tu cuenta principal.
- **Ripor:** pulsa **Conectar Ripor**, arrastra el botón a tu barra de favoritos y púlsalo en ripor.co con tu sesión iniciada.
  Después vuelve a iniciar sesión en Ripor: la de antes pasó a Linky. Linky la mantiene activa; si vence, te avisa.
- **Google Chat** (opcional): pega el enlace del espacio (*Apps e integraciones → Webhooks*), o usa el que puso tu líder.
  Abajo, **Cuenta del área para Google Chat** dice si el área conectó su cuenta (la de Data, por ejemplo): con ella, tus
  automatizaciones leen lo que te responden o te mencionan en el espacio y contestan en el hilo.
  **Cambiar espacio** pone otro enlace o nombre; **Desconectar** lo quita.
- **GitHub** (opcional, varias cuentas): **Cambiar acceso** vuelve a conectar una cuenta con el código o un token nuevo, y
  **Agregar cuenta** suma otra, de empresa o personal. Ya conectado, **Volver a conectar Google** y **Cambiar la dirección iCal**
  siguen a la mano.

Lo que pegas se guarda cifrado y no se vuelve a mostrar. Desde la terminal de tu equipo:

```bash
npm run linky -- google login                  # Calendar, Gmail, Chat y Ripor con Google
npm run linky -- google login --account <correo>   # opcional: otra cuenta, solo lectura
npm run linky -- ripor login                   # toma lo de tu último día reportado
npm run linky -- profile                       # lo que Linky sabe de ti; --set '<json>' lo corrige
npm run linky -- chat login                    # opcional
npm run linky -- calendar meetings --weeks 3   # luego calendar confirm|ignore --title "<evento>"
npm run linky -- doctor                        # todo en verde
```

El proyecto de Ripor es el de tu **área**, distinto de los proyectos de Azure. Sin un día reportado, lo eliges con `ripor catalog`
y `ripor setup`.

## Varios chats a la vez

Linky sigue trabajando aunque cambies de chat, recargues o cierres la pestaña; al volver ves lo que lleva y lo que falta.
Puedes tener todos los chats que quieras y hasta 3 trabajando a la vez. En la barra lateral, los tres puntos marcan los
que están trabajando y el punto blanco, los que terminaron mientras mirabas otro. **Detener** para solo el chat abierto.

### Para qué sirve el chat

- Cualquier tema de tu trabajo: registrar el día, textos, documentos, análisis, código o aprender algo que necesites. Lo personal y lo
  que pueda hacerle daño a alguien no lo atiende. Si frena algo que sí es de trabajo, escríbelo de nuevo y cuéntale para qué es.
- Siempre es Linky: puedes pedirle otro tono, más detalle o que revise algo como un experto, no que sea otro personaje.
- **Uso del asistente** (menú de tu cuenta) muestra cuánto llevas hoy, tu tope y qué queda registrado cuando algo se frena: tu nombre, la
  fecha, el motivo y dónde, nunca lo que escribiste. Linky te avisa al 80 % del tope.
- Antes de escribir en Azure, Ripor, Chat, una hoja o un mensaje, Linky revisa el texto. Si parece amenazar, insultar o engañar a alguien, no
  lo escribe. Si es un error, cuéntalo como un hecho («el cliente dijo…») o cambia la frase; si sigue igual, escríbelo tú en el sistema y
  avísale a un admin.
- Si una respuesta queda cortada, pulsa **Continuar**.

### Lo que Linky recuerda de ti

- Dile cómo te gusta trabajar (formato de las respuestas, etiquetas, a quién mencionar) y lo tiene en cuenta en todos tus chats.
- Si cambias de idea, díselo: cambia el recuerdo en vez de guardar otro. También puedes pedirle que olvide algo.
- Pregúntale por algo que hablaste en otro chat: te dice en cuál está, te deja el enlace para abrirlo y trae lo que necesitas.
- En **Memoria** ves todo lo que recuerda y lo borras cuando quieras. Es solo tuyo: no usa nada de otras personas. Un recuerdo no cambia
  quién es Linky ni sus reglas: uno así no se guarda y, si ya estaba, aparece como «No se usa».

## Registrar tu día por chat

Escribe o dicta (micrófono del cuadro de mensaje, o `Ctrl`/`⌘` + `Shift` + `Espacio`). Ejemplos:

| Dices | Linky hace |
|---|---|
| «¿Qué hice hoy?» | Junta Azure, reuniones, Ripor y commits del día; dice qué fuente no cargó |
| «Registra esas horas en Azure» | Propone horas reales por Task y espera tu aprobación |
| «Registra mi día en Ripor» | Arma el reporte con lo que hay en Azure y espera tu aprobación |
| «¿Qué me falta en Ripor este mes?» | Lista los días pendientes |
| «Estado» | Revisa tus conexiones (`doctor`) |

Puedes adjuntar fotos y archivos como evidencia ([Adjuntar archivos](#adjuntar-archivos)).

<p align="center">
  <img src="assets/web-dia.png" alt="El asistente resume el día" width="720">
</p>

## Adjuntar archivos

Con el clip, arrastrando o pegando. Linky mira el contenido de cada archivo, no su nombre: un archivo con la extensión
equivocada se acepta o se rechaza por lo que realmente es. Hasta 12 por mensaje y 25 MB cada uno (el límite lo fija tu
administrador).

| Tipo | Qué pasa |
|---|---|
| **Imágenes**: JPEG, PNG, GIF, WebP, HEIC y HEIF (iPhone), AVIF, TIFF, BMP, ICO | Las que la IA y Azure no leen (HEIC, AVIF, TIFF, BMP, ICO) se guardan convertidas a JPEG o PNG, y el chip lo dice. Las muy grandes se reducen a 2560 px por lado |
| **Fotos RAW de cámara** (CR2, CR3, NEF, ARW, DNG, ORF, RW2, RAF…) | Se guarda la vista previa JPEG que trae el archivo; los datos del sensor no se leen. Si no trae vista previa, se rechaza |
| **SVG** | Se guarda tal cual y el asistente lo lee como texto (no lo dibuja) |
| **PDF**, **Word** (.docx, .doc), **Excel** (.xlsx, .xls), **PowerPoint** (.pptx, .ppt) | El asistente lee el texto, las hojas completas ([cómo preguntar](#preguntar-sobre-una-hoja)) y las diapositivas con sus notas. Las imágenes y gráficos dentro de los documentos no se leen, pero tú sí los ves en el visor |
| **OpenDocument** (.odt, .ods, .odp) y **RTF** | Igual: se lee el texto |
| **Pages, Numbers y Keynote** | Su texto está en un formato que Linky no lee; sí se ve la vista previa que trae el paquete, y el asistente la recibe si su modelo lee imágenes |
| **Texto, CSV, JSON, Markdown y código** | Se leen completos (hasta 400 000 caracteres). Los CSV de Excel en español (con «;» y tildes) también |
| **Correos** (.eml, .msg) | Se leen el remitente, los destinatarios, la fecha, el asunto y el cuerpo; de los adjuntos del correo se lista el nombre y no se abren |
| **Audio**: MP3, M4A, WAV, OGG, WebM, FLAC, AIFF, AMR, WMA | Se guarda, se puede reproducir y adjuntar, hasta 30 minutos (o lo que ponga tu administrador). Si el servidor tiene transcripción, el asistente recibe lo que se dice de los primeros 10 minutos como máximo; uno más largo se guarda y el asistente sabe que no lo escuchó. Lo transcrito cuenta en tu consumo del día |
| **Video**: MP4, MOV, WebM, MKV | Se comprime en tu equipo antes de subirlo y sirve [solo como evidencia](#videos-de-evidencia): el asistente no lo ve ni lo escucha |

**Comprimidos** (zip, rar, 7z, gz, tar, bz2, xz, iso…) no se adjuntan: Linky responde con un mensaje claro, también si
el archivo se llama `.pdf` o `.jpg`. Los documentos de Word, Excel, PowerPoint, OpenDocument y las apps de Apple son ZIP por dentro y sí se
aceptan. Abre el comprimido y adjunta cada archivo por separado. Un documento que por dentro ocupa muchísimo más de lo que pesa (por tamaño,
por cantidad de partes o por cuánto crece al abrirse) tampoco se abre: si es tuyo, guárdalo de nuevo desde su programa o divídelo.

### Qué se hace con cada formato

La tabla sale de una prueba que recorre un archivo de cada formato: si Linky cambia, la prueba no pasa hasta que esto diga lo mismo.

<!-- formatos: la escribe web/tests/formatos-matriz.test.ts -->
| Formato | Se recibe | Se ve | Lo lee la IA | Se cambia | Se genera |
|---|---|---|---|---|---|
| Word (.docx) | Sí | Como en su programa | Sí | Sí, en su sitio | Sí |
| Word 97-2003 (.doc) | Sí | Solo su texto | Sí | Se rehace en DOCX | No |
| Excel (.xlsx) | Sí | Como en su programa | Sí | Sí, en su sitio | Sí |
| Excel 97-2003 (.xls) | Sí | Sus datos, sin formato | Sí | Se rehace en XLSX | No |
| PowerPoint (.pptx) | Sí | Como en su programa | Sí | Sí, en su sitio | Sí |
| PowerPoint 97-2003 (.ppt) | Sí | Solo su texto | Sí | Se rehace en PPTX | No |
| Texto OpenDocument (.odt) | Sí | Solo su texto | Sí | Sí, en su sitio | Sí |
| Hoja OpenDocument (.ods) | Sí | Sus datos, sin formato | Sí | Sí, en su sitio | Sí |
| Presentación OpenDocument (.odp) | Sí | Solo su texto | Sí | Sí, en su sitio | Sí |
| PDF | Sí | Como en su programa | Sí | Sus páginas, no su texto | Sí |
| RTF | Sí | Solo su texto | Sí | Sí, rehecho sin su diseño | Sí |
| Pages, Numbers y Keynote | Sí | Su vista previa | Su vista previa, si su modelo lee imágenes | No | No |
| Página web (.html) | Sí | Aislada, sin sus guiones | Sí | Sí, en su sitio | Sí |
| Markdown | Sí | Como texto | Sí | Sí, en su sitio | Sí |
| Texto (.txt) | Sí | Como texto | Sí | Sí, en su sitio | Sí |
| CSV | Sí | Sus datos, sin formato | Sí | Sí, en su sitio | Sí |
| TSV | Sí | Sus datos, sin formato | Sí | Sí, en su sitio | Sí |
| JSON | Sí | Como texto | Sí | Sí, en su sitio | Sí |
| JSON por líneas (.jsonl) | Sí | Como texto | Sí | Sí, en su sitio | Sí |
| XML | Sí | Como texto | Sí | Sí, en su sitio | Sí |
| Código y configuración (py, js, ts, sql, yaml, css, log…) | Sí | Como texto | Sí | Sí, en su sitio | Sí, como texto |
| SVG | Sí | Sí | Sí | Sí, en su sitio | Sí |
| PNG | Sí | Sí | Si su modelo lee imágenes; si no, el texto que traiga (OCR) | Pasa a PNG, JPG o WebP | Sí |
| JPG | Sí | Sí | Si su modelo lee imágenes; si no, el texto que traiga (OCR) | Pasa a PNG, JPG o WebP | Sí |
| WebP | Sí | Sí | Si su modelo lee imágenes; si no, el texto que traiga (OCR) | Pasa a PNG, JPG o WebP | Sí |
| HEIC, AVIF, TIFF, BMP e ICO | Sí, como JPG | Sí | Si su modelo lee imágenes; si no, el texto que traiga (OCR) | Pasa a PNG, JPG o WebP | No |
| Correo (.eml) | Sí | Como en su programa | Sí | Como borrador nuevo | Como borrador |
| Correo de Outlook (.msg) | Sí | Como en su programa | Sí | Como borrador nuevo | No |
| Audio (mp3, wav, m4a, ogg…) | Sí | Con el reproductor del navegador | Si el servidor transcribe | No | No |
| Comprimidos (zip, rar, 7z, tar, gz…) | No | — | — | — | No |
| Video (mp4, webm, mov…) | Como evidencia, de hasta 3:00 (lo cambia el admin); uno más largo se recorta antes de subirlo | Con el reproductor del navegador | No: sabe cuánto dura y pesa, no qué muestra | No | No |
<!-- /formatos -->

Un archivo dañado, protegido con contraseña o demasiado pesado de procesar no tumba nada: si es una imagen se rechaza con
el motivo; si es un documento se guarda y el chip avisa «No se pudo leer su contenido: el asistente no lo verá». Lo
que el asistente no pudo leer de un archivo se lo dice Linky tal cual, para que no lo adivine.

### Videos de evidencia

Una grabación de pantalla o un video del celular se adjunta como cualquier archivo, aunque pese cientos de MB (hasta 2 GB): Linky lo
comprime **en tu equipo** y sube solo el resultado, un MP4 que abre en cualquier parte. El original no sale de tu equipo ni cambia.

- **Mientras se comprime** el chip muestra el avance y cuánto falta, y puedes seguir escribiendo y enviando. El video se queda en el cuadro
  y lo envías cuando esté listo. La **x** lo cancela.
- **Duración:** 3 minutos, o lo que haya puesto tu administrador. Si el tuyo dura más, **Recortar** te deja elegir el inicio y el fin ahí
  mismo. Hasta 2 videos por mensaje.
- **Sonido:** se conserva como voz clara. **Quitar sonido** lo saca y **Poner sonido** lo devuelve.
- **Privacidad:** el resultado no lleva la ubicación, el modelo del teléfono ni los demás datos de la grabación.
- **El asistente no lo analiza.** Sabe cómo se llama, cuánto dura y cuánto pesa, nada más. Para que lea algo de la pantalla, adjunta una
  captura.

En una Task va como adjunto de Azure, con su enlace en la descripción; lo apruebas en la misma tarjeta que las fotos. En Ripor la
evidencia es un enlace: usa el de la Task.

Usa Chrome, Edge o Firefox al día; Chrome y Edge son los que más comprimen. En otro navegador entra el video que ya pese menos de 25 MB.

### Ver un archivo

En el chat cada archivo ya se ve en miniatura: la primera página de un PDF o un Word, la primera lámina, las primeras filas de una
hoja, la página web, la imagen o las primeras líneas de un texto. Lo que entrega Linky trae la vista previa en su tarjeta; lo que
adjuntas, en su recuadro. Tócalo, o **Ver** en un documento que armó Linky, y se abre completo, como en su programa, sin descargarlo:

| Archivo | Cómo se ve |
|---|---|
| **Word** | Por páginas, con estilos, tablas, imágenes, gráficas, encabezados, pies, notas y cambios marcados |
| **Excel** | Por pestañas, con sus colores, formatos de número, celdas combinadas, formato condicional, filas fijas, imágenes y gráficas. Elige una celda para leerla completa arriba |
| **PowerPoint** | Por láminas, con las notas del orador debajo de cada una |
| **PDF** | Por páginas; su texto se puede elegir y copiar |
| **CSV, Excel antiguo y OpenDocument (.ods)** | En la misma rejilla de Excel, con los datos sin formato |
| **Correos** | Con su formato y la lista de adjuntos. Las imágenes que están en internet no se cargan: así nadie sabe que lo abriste |
| **Páginas y presentaciones HTML** | Como página o lámina por lámina (reveal.js, impress.js, Marp y parecidas), o su código. Siempre aisladas: sus guiones no corren, no salen a internet, sus enlaces y formularios están apagados y arriba se dice que es un archivo, no Linky. Si usa archivos que no vienen adentro, se nombran. El aislamiento está probado en Chrome |
| **Imágenes, audio, video, texto y código** | En el visor; el texto, con números de línea |

Abajo están la página (escribe un número para ir a ella), el zoom, **Ajustar al ancho** y **Buscar**, que encuentra en todo el
archivo sin importar tildes ni mayúsculas. Arriba, **Descargar**, las versiones del documento y las flechas para pasar por todos los
archivos de la conversación. En el celular, acerca con dos dedos.

| Tecla | Qué hace |
|---|---|
| ← y → | Archivo anterior y siguiente; en una hoja con la rejilla elegida, la celda de al lado |
| Re Pág, Av Pág, Inicio y Fin | Moverse por el archivo |
| + , − y 0 | Acercar, alejar y volver al tamaño inicial |
| Ctrl + F, Enter y Esc | Buscar, siguiente resultado y cerrar |

Un documento de Linky abre con el archivo tal como lo vas a descargar; **Contenido** muestra lo mismo en una sola página, con los
datos de cada gráfica, y aparece solo mientras el archivo termina de llegar. Lo que no se pueda mostrar igual que en su programa (un SmartArt sin dibujo, una imagen EMF, un formato
antiguo) se dice en una línea arriba, y siempre puedes descargarlo.

### Cambiar una hoja de Drive

Pega el enlace de la hoja o del Excel y pide el cambio: «agrega el hito 1.3 con estas dos tareas antes de los totales», «borra la fila
165», «pon en verde lo entregado», «la fila 20 con el formato de la 12». Linky conserva cómo se ve tu hoja: el gris de los hitos, el
color de cada estado y las fórmulas. Antes muestra qué va a quedar; agregar y borrar filas siempre espera tu permiso.

### Preguntar sobre una hoja

Adjunta el Excel o el CSV y pregunta: «¿Cuánto vendió cada sede en marzo?», «Los diez clientes con más pedidos», «Cruza esta hoja con
la de metas y dime quién no llegó». Linky revisa **todas las filas**, sin importar cuántas sean, y te dice cuántas revisó.

- Filtra, agrupa (también por día, semana, mes, trimestre o año), suma, cuenta, promedia, ordena, calcula entre columnas y cruza dos
  pestañas o dos archivos.
- Entiende los títulos en otra fila, las celdas combinadas, las fechas y los números como se escriben aquí (1.234.567,89).
- Si la hoja trae su propia fila de totales, no la suma dos veces. Si una columna de números tiene celdas con texto, te lo dice.
- Las fórmulas valen por el resultado que guardó Excel.

### Documentos largos, escaneados y fotos

- **Un PDF o un Word largo** no se lee completo en cada mensaje: el asistente ve el comienzo y busca o lee las páginas que hagan falta. Te
  dice en qué página está lo que encontró.
- **Un PDF escaneado** (hojas fotografiadas, sin texto) se lee hoja por hoja si tu administrador conectó un proveedor de IA que lea
  imágenes. Las primeras seis se leen al enviarlo; las demás, cuando las pidas.
- **Una foto o una captura** se lee igual.
- Si no hay un proveedor que lea imágenes (o ninguno pudo leerla en ese momento), Linky saca en su propio servidor el texto que
  traen la foto o las hojas (OCR, en español), sin enviarlas a nadie. Endereza las fotos giradas o torcidas y soporta sombras, poco
  contraste y páginas que mezclan texto e imagen. Es solo el texto: no firmas, sellos, fotos ni gráficas, y el asistente lo sabe.
  Si algo se lee con dificultad, avisa que puede tener errores; lo que no tenga texto legible te lo dice, con lo que hace falta. La
  letra muy borrosa o escrita a mano puede no leerse. Tú sí las ves en el visor.

### Fotos, videos y documentos de evidencia en una Task

Cuando Linky prepara una Task con evidencias, la tarjeta de permiso muestra **cada foto, video o documento** con su nombre y **a qué
Task o HU va**: las fotos en miniatura y los documentos con su ícono; al tocarlos se abren en el visor. Van como documento PDF,
Word, Excel, PowerPoint, OpenDocument y CSV (hasta 60 MB, lo que recibe Azure): quedan adjuntos a la Task y con su enlace en la
descripción. Pídelo como una foto: «adjunta el informe a la Task». Antes de permitir puedes **quitar** una, **pasarla a otra Task** que también espera permiso o **agregar**
otra de la conversación; la vista previa se rehace con ese cambio y **Permitir** escribe exactamente lo que ves.

<p align="center">
  <img src="assets/web-evidencia-tarjeta.png" alt="Tarjeta de permiso de dos Tasks con sus fotos de evidencia" width="720">
</p>

## Registrar tu día por CLI o MCP

Con MCP, el asistente ejecuta las herramientas (`linky_day`, `azure_hours`, `ripor_preview`…) y te muestra cada
preview. Con CLI, tú ejecutas el comando; cada comando acepta `--help`.

```bash
npm run linky -- day --date 2026-11-25         # todo el día en una llamada (--all, --mail opcionales)
npm run linky -- azure hours --date 2026-11-25 # propuesta de horas por Task (preview, no escribe)
npm run linky -- azure hours --apply --approve --snapshot <hash>
npm run linky -- ripor preview --auto --date 2026-11-25
npm run linky -- ripor apply --approve --by <tu nombre> --snapshot <hash>
```

Para un día ya pasado usa su `--date`: al aplicar, las Tasks que iniciaron ese día quedan con inicio ese día y sus
horas cuentan para él en el informe de horas.

El `<hash>` es el `snapshotHash` del preview que acabas de revisar. La tabla completa de comandos y herramientas MCP
está en el [README](../README.md#comandos-y-herramientas-mcp).

## Aprobar

Linky siempre arma una vista previa antes de escribir. Cuándo te pregunta depende del modo que elijas junto al cuadro de
escribir:

| Modo | Qué hace |
|---|---|
| **Normal** | Aplica lo simple y reversible (crear una Task, pasarla a En Curso, poner su entrega planeada) y pide permiso para borrar, entregar, registrar horas, Ripor, Google Chat y cambios en lote |
| **Acceso total** | Solo pide permiso para borrar |

- Cuando pide permiso aparece una tarjeta con lo que se va a escribir, el motivo y los botones **Permitir** y **No
  permitir**.
- Puedes seguir conversando con un permiso pendiente: queda una franja encima del cuadro de escribir y Linky te lo recuerda.
- Si quieres un cambio, escríbelo: Linky prepara la propuesta nueva y la anterior deja de valer.
- Por MCP o CLI siempre se pregunta: respondes «sí» al asistente (herramienta con `approved: true`) o pasas `--approve`
  con el hash.
- Si algo cambió entre la vista previa y tu permiso, no se escribe nada y Linky propone de nuevo.
- Si el resultado queda **incierto** (no se sabe si Ripor o Azure guardó), no repitas: pide conciliar
  (`ripor reconcile`, `azure task reconcile`, `chat reconcile`).

<p align="center">
  <img src="assets/web-aprobar-azure.png" alt="Tarjeta de aprobación de horas en Azure" width="49%">
  <img src="assets/web-aprobar-ripor.png" alt="Tarjeta de aprobación del reporte de Ripor" width="49%">
</p>

Las descripciones no llevan fechas (la fecha va solo en su campo). Cerrar le corresponde a tu líder: puedes pedírselo
desde Linky.

## Ripor del mes

```bash
npm run linky -- ripor month --suggest         # días laborables pendientes del mes, con propuesta
npm run linky -- ripor preview --auto --date <día pendiente>
```

En el chat: «¿Qué me falta en Ripor este mes?». Linky también te dice si en Azure falta algo. Se registra un día a la vez, cada uno con su aprobación. Sábados,
domingos y festivos de Colombia no se exigen; si trabajaste uno, pídelo para esa fecha.

<p align="center">
  <img src="assets/web-ripor-aprobado.png" alt="Reporte de Ripor registrado" width="720">
</p>

## Gestionar Azure

En la web, **Azure** (barra lateral) muestra el sprint con sus HU y Tasks: las tuyas, las de tu equipo si eres líder o las de
todas las personas si eres admin. Elige otro sprint arriba y cambia entre **Lista** y **Tablero** (una columna por estado).

- **Proyecto.** La primera lista de arriba trae los proyectos de todas tus organizaciones conectadas. **Todos los proyectos**
  muestra cuánto tienes por entregar en cada uno y qué es; al tocar un proyecto o un item, se abre ahí. Un proyecto sin un sprint
  en curso se muestra completo, y **Todo el proyecto** hace lo mismo en cualquiera. Programar un cambio o pedírselo a tu líder
  funciona en tu organización principal.

- **Filtra** con **Persona** (**Yo**, **Todas las personas** o **Todo**), con el buscador (título, número o etiqueta) y con
  **Filtros** (**Estados**, **Etiquetas**, **Agrupar** y **Ordenar**). **Atrasadas** deja solo las Tasks con la entrega
  vencida; al tocar una cifra del resumen de estados también se filtra. **Limpiar** quita los filtros.
- **Plegar y desplegar.** Cada HU tiene su flecha y muestra cuántas Tasks van entregadas y sus horas. Con la vista en
  **Lista**, **Plegar todo** y **Desplegar todo** están dentro de **Filtros**.
- **Cambia en el sitio** el estado, la persona, el día y las horas de cualquier fila. En el **Tablero**, arrastra una Task
  a otra columna para cambiar su estado. Lo de rutina se aplica de una vez; los cambios de estado, persona y día muestran
  **Deshacer** por unos segundos. Entregar, cerrar, registrar horas o asignar a otra persona muestra antes la vista previa.
- **Detalle.** Toca una HU o Task para ver su descripción, sus Tasks, comentarios, código, adjuntos y campos. Con
  **Editar título y descripción** cambias el texto.
- **Elige uno o varios** con la casilla de cada fila. Aparece la barra de acciones: **Cambiar estado**, **Mover**,
  **Asignar** (líder y admin), **Etiquetar**, **Clonar**, **Editar** (solo con uno), **Programar** y **Pedir a mi líder**
  (si eres usuario o líder). **Quitar selección** las deja.
- **Pedir a mi líder** envía la solicitud con los números elegidos a **Mensajes** (ver [Mensajes](#mensajes)).
- **Con Linky.** La barra de elegidos y el detalle piden al asistente: **Refinarlas**, **Qué falta para entregarlas**,
  **Resumirlas**, **Preparar la entrega** o **Proponer sus Tasks**. **Pedirle a Linky**, en el encabezado, trae pedidos
  del sprint: **Resumir el sprint**, **Organizar mis Tasks por día**, **Resolver lo atrasado**, **Revisar las reglas del
  área** y, si eres líder, **Ver cómo va mi equipo**.
- **Programar** abre una automatización con ese cambio para la fecha y hora que elijas
  (ver [Automatizaciones](#automatizaciones)). **Escribirle a …** en el detalle abre un mensaje a esa persona.
- **Task**, **HU** (si tu rol la crea o activaste **Puedo crear HU** en ese proyecto) y **Sprints** (líder y admin), arriba,
  crean lo nuevo. Sin el permiso, **HU** sale con candado: al tocarlo ofrece activarlo o pedírsela a tu líder. En **Sprints** están
  **Crear uno**, **Cambiar nombre o fechas** y **Borrar uno vacío**. **Mover de sprint** pasa una HU o Task a otro sprint,
  con sus Tasks pendientes si lo pides.
- Siempre ves cómo quedaría (**Ver cómo quedaría** y luego **Aplicar en Azure**), y al final qué quedó y qué no, con su enlace.

<p align="center">
  <img src="assets/web-azure.png" alt="Módulo de Azure con las HU del sprint, sus Tasks, personas, días y estados" width="720">
</p>

En el chat pides lo mismo con tus palabras, y varias cosas a la vez: «clona esta HU al siguiente sprint con sus Tasks»,
«pasa lo pendiente de Ana al sprint que viene», «¿qué PR me falta revisar?».

```bash
npm run linky -- azure board                                # el sprint
npm run linky -- azure find --state abiertos --person yo
npm run linky -- azure manage                               # crear, clonar, mover, cerrar: opciones y ejemplo
```

### Crear tus HU

Si en Azure puedes crear tus propias HU en un proyecto, actívalo y Linky las crea, clona y refina contigo sin pasar por
tu líder (siempre con vista previa y tu permiso, con tu estilo y los campos de tu equipo).

- **Dónde.** En **Conectores › Azure DevOps › Crear HU**, en el candado de **HU** del módulo de Azure o en el de los nodos
  **Crear una HU** y **Clonar la HU a otro sprint** de las automatizaciones: **Yo puedo crear HU en este proyecto**. En el
  chat: «yo puedo crear mis HU en este proyecto» o «quítame crear HU».
- **Qué hace.** Linky le pide a Azure validar una HU con tu token y los campos obligatorios de tu equipo, **sin crear
  nada**. Si Azure lo permite, queda activo en ese proyecto; si no, te dice por qué (sin permiso, un campo obligatorio…)
  y puedes pedírsela a tu líder.
- **Por proyecto.** Activo en uno no vale en otro. **Quitar** lo desactiva.
- **Tu líder o un admin** también te lo activan o te lo quitan (ver [Roles](ROLES-Y-PERMISOS.md#puedo-crear-hu)). Si aún no
  conectas Azure, queda **pendiente de comprobar** hasta que lo conectes.
- **Si Azure deja de permitirlo**, Linky te lo dice al intentarlo, lo quita y te ofrece pedírsela a tu líder.

```bash
npm run linky -- azure hu-permission --on --project "<proyecto>"   # comprueba (sin crear nada) y activa
npm run linky -- azure hu-permission --off --project "<proyecto>"  # lo quita
```

## Informe de horas del sprint

En la web, **Informe de horas** (barra lateral). Por día del sprint muestra las horas completadas en Azure, las
reportadas en Ripor, las que exige tu jornada y la diferencia. Los días sin horas, sin Ripor, sin Azure o con horas
distintas salen resaltados. Elige otro sprint en el selector; **Leer de nuevo** vuelve a consultar Azure y Ripor.

```bash
npm run linky -- report hours [--sprint "Sprint 12"]
```

El informe solo lee: para corregir un día usa `azure hours` o `ripor preview --auto --date <día>`. Si eres admin,
la pestaña **Área** muestra a todas las personas por día y exporta un CSV para Excel.

## Documentos

Pídelos en el chat con lo que necesitas: «Hazme un informe del sprint en Word con una tabla de horas por persona y una
gráfica». Linky arma el archivo y el chat muestra su tarjeta con el nombre, cuántas páginas, hojas o diapositivas tiene, su vista
previa, **Ver** y **Descargar**. La vista previa o [Ver](#ver-un-archivo) abren el archivo real, por páginas, pestañas o láminas.

| Formato | Qué lleva |
|---|---|
| Word | Portada opcional, títulos, párrafos con **negrita**, *cursiva* y enlaces, listas, recuadros destacados, tablas y gráficas. Las tablas repiten su encabezado en cada página; las gráficas son de Word: clic derecho, **Editar datos** |
| Excel | Una o más hojas con encabezado fijo y filtros; números, moneda, porcentajes y fechas con su formato real; fórmulas (SUM, AVERAGE, MIN, MAX, COUNT, ROUND, ABS e IF) y gráficas de Excel ligadas a sus celdas; color y negrita por celda, fila, columna o según lo que diga la celda |
| PowerPoint | Portada, agenda, secciones, columnas, comparaciones, cifras grandes, citas, imagen a toda la lámina, tablas, gráficas y diagramas editables, cierre y notas del orador |
| PDF | El mismo contenido de Word, con gráficas vectoriales y números de página; una presentación sale lámina por lámina |
| Texto (txt), Markdown y RTF | El texto con sus tablas; las gráficas van como la tabla de sus datos |
| Página web (html) | Un documento sale como una página corrida. Una presentación sale como presentación: un solo archivo que abre sin internet en cualquier navegador, con sus gráficas, diagramas, imágenes y notas |
| OpenDocument (odt, ods y odp) | Lo mismo que Word, Excel y PowerPoint, para LibreOffice: estilos con nombre, tablas, fórmulas que se recalculan, filtros, láminas con sus notas. Las gráficas y los diagramas van como imagen: para editarlos dentro del archivo sirven Word, Excel o PowerPoint |
| CSV, TSV, JSON, JSON por líneas y XML | Los datos con los números sin formato. Un libro de varias hojas sale en un archivo por hoja (en CSV, TSV y JSON por líneas) |
| Imagen (PNG, JPG, WebP y SVG) | Una gráfica, una tabla o un diagrama solos, con su título. Si el documento tiene varios, uno por archivo |
| Código y texto con su extensión | Un script, una consulta, una configuración o un registro (py, js, ts, sql, yaml, css, json, log…) tal como se escribió. Se descarga y se ve como texto; aquí nunca se ejecuta. No se crean programas (exe, bat de acceso directo, lnk…) ni comprimidos |
| Correo (eml) | Un borrador con destinatarios, asunto, texto y los adjuntos del chat que digas. Lo abres en tu correo, lo revisas y lo envías tú: Linky no envía nada |

**Gráficas:** columnas, barras horizontales, líneas, áreas, torta, dona, combinada con segundo eje, dispersión, histograma y
cascada; apiladas o al 100 %. Puedes pedir colores por nombre o código (por serie o por punto), el orden, las etiquetas, los
porcentajes, la leyenda, los nombres de los ejes y el tamaño.

**Estilo:** «más estilo», «tipo glass», «modo oscuro» o «colores vivos» cambian el tema y la paleta. En PDF y página web, el tema
oscuro y el de vidrio (degradado oscuro con tarjetas translúcidas, liviano de abrir) ponen el fondo oscuro; en Word, Excel y
PowerPoint el papel queda blanco y el tema aviva los colores.

**Presentaciones:** pídelas con los datos, un documento o una hoja del chat («hazme 6 láminas con esto»). La letra se ajusta a lo que
lleva cada lámina; si algo no cabe, Linky lo reparte o te lo dice. En PDF sale una página por lámina, sin las notas.

**Diagramas:** de flujo, con carriles, de secuencia, entidad-relación, organigrama, línea de tiempo, Gantt, mapa mental y
arquitectura. Di los pasos con tus palabras: Linky los acomoda, los muestra en el chat y los descargas como PNG, SVG o PDF. En
Word, Excel y PowerPoint entran como formas que puedes mover, escribir y colorear.

**Imágenes:** las que subes al chat (JPEG, PNG, GIF o WebP), en el lugar que digas: a un lado con el texto corriendo junto a ella,
con su tamaño, su pie y recortada en cuadrado, en círculo o a otra proporción. Linky no genera fotos ni ilustraciones.

**Firmas:** sube una foto de tu firma, o dibújala con el botón de la firma junto al clip, y di dónde va. Linky le quita el fondo y la pone sobre la línea con el nombre, el
cargo y la fecha. Para los demás firmantes deja la línea. Es la imagen de tu firma, no una firma digital certificada, y Linky nunca
inventa ni imita una.

**Presentación en HTML:** pídela así o pasa una que ya tengas («ahora en página web»). Se acomoda a la pantalla: en un celular las columnas
van una debajo de otra, las tablas anchas se vuelven fichas y las gráficas se redibujan para leerse sin ampliar.

| Para | Haz |
|---|---|
| Pasar de lámina | Flechas, Espacio, clic, o desliza con el dedo. Inicio y Fin van a la primera y a la última |
| Ver las notas | `N`, o el botón de notas |
| Presentar con notas en otra ventana | `O` abre la vista del orador: la nota, lo que sigue y el tiempo |
| Pantalla completa | `F` |
| Guardar en PDF | El botón de imprimir: sale una lámina por página |

Está probada en Chrome, en pantallas de 320 × 568 a 1920 × 1080. En Safari y Firefox, y en un celular de verdad, ábrela una vez antes
de presentar: la impresión, la pantalla completa y la vista del orador dependen de cada navegador.

**Con tu plantilla:** sube una presentación (.pptx o .potx) y pide las láminas con ella. Salen con sus fondos, su letra y sus colores.

### Archivos que subes

Súbelos y di qué cambia. Linky toca solo eso: el diseño, las macros y lo demás quedan como estaban, y el original sigue ahí.

| Archivo | Qué puedes pedir |
|---|---|
| Word | Cambiar textos (también en encabezados, pies y notas), párrafos, títulos, listas, filas, columnas y celdas; el formato de un párrafo; cambiar, mover o agregar imágenes, gráficas, tablas, diagramas y tu firma |
| Excel | Celdas, filas, columnas, fórmulas, hojas, orden, formato, anchos, filtros y filas fijas; agregar gráficas o cambiar el tipo y los datos de las que tiene. Las fórmulas, los totales y las gráficas se ajustan a lo que agregas o quitas |
| PowerPoint | Títulos, textos, tablas, gráficas, imágenes y notas; agregar, copiar, mover o quitar láminas |
| HTML | Textos, imágenes, colores y título; en una presentación, también agregar, copiar, mover o quitar láminas y cambiar sus notas. Lo demás del archivo queda igual |
| OpenDocument (odt, ods y odp) | Textos y celdas en su sitio: lo demás del archivo queda igual y las fórmulas que dependen de la celda guardan su valor nuevo. Otro cambio (quitar una lámina, una tabla, un título) lo rehace con su contenido, en el mismo formato, y te dice qué no pasó |
| Word, Excel y PowerPoint antiguos (doc, xls, ppt) y RTF | Lo que pidas sobre su contenido. Ese formato no se escribe: sale en docx, xlsx o pptx (el RTF, en RTF), con lo que no pasó dicho |
| CSV, TSV, txt, Markdown, JSON, XML y código | Celdas, filas, columnas y orden en un CSV o TSV; renglones y secciones en los demás |
| Imágenes | Pasarla a PNG, JPG o WebP. Su dibujo no se edita |
| Correos | Uno recibido no se cambia: Linky arma un borrador nuevo con lo que dice, y los adjuntos que lleve se los das en el chat |
| PDF y fotos | Unir, dividir, ordenar, girar o quitar páginas; poner un texto, un sello, una marca de agua, números de página o tu firma. Unas fotos también salen como un PDF |

- **El texto de un PDF no se cambia en su sitio.** Linky puede leerlo y rehacerlo en Word o en otro PDF, con otro diseño.
- **Pasar un Word, Excel o PowerPoint tuyo a otro formato** lo rehace con su contenido. El diseño cambia y Linky te dice qué no pasó.
- **Fórmulas.** Si quitar una fila o columna daña una fórmula, Linky no lo hace y te dice cuál. Las que usan funciones que Linky no calcula
  muestran su valor al abrir el archivo en Excel.

**Cambiar algo:** dilo como se lo dirías a una persona. Cambia solo eso, crea otra versión y la tarjeta muestra qué cambió.

| Pides | Qué pasa |
|---|---|
| «No, una dona», «mejor horizontales», «verde y gris», «sin colores», «más grande» | Cambia la gráfica; los datos siguen igual |
| «Quita la tabla», «cámbiale el título», «ponla en la segunda hoja» | Cambia esa pieza y deja las demás |
| «Agrega a Centro con 60 y ordénalo de mayor a menor» | Cambia las filas; los totales, las fórmulas y la gráfica siguen cuadrando |
| «Los hitos en gris y negrita», «Terminado en verde y En curso en azul» | Colorea esas celdas de la hoja; el color sigue a su fila al agregar, quitar u ordenar |
| «Agrega un paso antes de aprobar», «en horizontal», «ese en verde», «quita el tercero» | Cambia el diagrama y vuelve a unir las flechas |
| «Mete este diagrama en el Word», «pon esta foto a la derecha», «fírmalo aquí» | Agrega la pieza donde dices |
| «Dame solo el diagrama en imagen» | Saca esa pieza aparte |
| «Ponle notas a la tercera», «agrega una lámina antes del cierre», «haz una comparación» | Cambia o agrega esa lámina |
| «Pásalo a PDF», «ahora en Excel», «en txt» | El mismo contenido en otro formato. Al volver a Excel, las fórmulas siguen ahí |
| «Que quepa en una página» | Ajusta la letra y los espacios hasta donde se lee bien; si no cabe, te dice en cuántas quedó |
| «Vuelve a la anterior» | Recupera la versión anterior como una nueva |

- **Los datos son tuyos o de tus herramientas.** Linky no inventa cifras: usa lo que le diste o lo que leyó en Azure,
  Ripor y demás; si falta algo te lo pregunta y pone la fuente en cada tabla o gráfica.
- **Las versiones se conservan.** Aparece «Informe v2.docx» con su tarjeta y la primera sigue ahí.
- **Queda en tu chat.** Es un adjunto cifrado tuyo: cuenta en tu espacio y se borra con la conversación. Nadie más lo ve.
- **El autor eres tú.** Tu nombre va en las propiedades del archivo.
- **Texto que parece fórmula.** Un valor que empieza con `=`, `+`, `-` o `@` queda como texto: en Excel nunca se
  ejecuta y en CSV se escribe con un apóstrofo delante.
- **Si lo editas fuera de Linky** y lo subes otra vez, se sigue cambiando como cualquier archivo que subes.
- **Tamaño.** Hasta 12 MB; 1.000 filas por tabla, 5.000 por hoja, 40 gráficas, 12 hojas y 60 diapositivas. Si algo pasa
  de ahí, Linky te lo dice y propone repartirlo.
- Para dejarlo en una Task de Azure, pídele a Linky que lo adjunte: va con la misma tarjeta que las fotos (ver
  [evidencia en una Task](#fotos-videos-y-documentos-de-evidencia-en-una-task)).

## Mensajes

<p align="center">
  <img src="assets/web-mensajes.png" alt="Mensajes: una solicitud recibida por el líder con sus opciones" width="720">
</p>

**Mensajes** (barra lateral) es la conversación uno a uno entre personas de Linky. Aparece en las instalaciones con
cuentas: el servidor del área y, por defecto, la cuenta de tu equipo.

- **Personas** agrupa a **Tu líder**, **Tu equipo** y **Otras personas**. Cada una muestra el último mensaje y cuántos no
  has leído. **Buscar persona** filtra la lista.
- Escribe y pulsa **Enviar** (o Enter; Shift + Enter hace un salto de línea). Escribe `#123` para mencionar una HU o Task:
  al tocarla se ve su resumen sin salir del chat.
- Si llegas desde Azure con **Pedir a mi líder** o **Escribirle a …**, los números aparecen en **Sobre**. Cada uno tiene su
  **x** para quitarlo.
- **Tu líder.** Abre el chat con esa persona y pulsa **Es mi líder**; con **Ya no es mi líder** lo quitas. Verá tus horas y le llegará lo
  que pidas. Si eres el líder, en ese chat confirmas **Es de mi equipo** para que le llegue lo que compartes, o lo quitas.
- **Solicitud a un líder.** Si escribes a un líder, puedes elegir **Mensaje** o **Solicitud**. Una solicitud queda
  **Pendiente** hasta que la resuelva; se envía con **Enviar solicitud**. Mientras esté pendiente, puedes
  **Retirar** la tuya.
- **Cómo la atiende el líder.** La tarjeta de la solicitud tiene:
  - **Hacerlo con Linky**: el asistente abre con el pedido escrito. Cuando quede en Azure, se marca como hecha.
  - **Automatizar**: abre el editor con **Llega una solicitud › Atender la solicitud**
    (ver [Automatizaciones](#automatizaciones)).
  - **Rechazar** y **Marcar hecha**, con una **Respuesta (opcional)**.

  Los estados son **Pendiente**, **Hecha**, **No aprobada** y **Retirada**. Sin un líder
  elegido, Linky pregunta a quién enviarla.

## Automatizaciones

<p align="center">
  <img src="assets/web-automatizaciones.png" alt="Página del editor de automatizaciones: barra delgada arriba, paleta angosta a la izquierda, el flujo con un Si y sus ramas Sí y No en el lienzo y los ajustes del nodo elegido a la derecha" width="720">
</p>

Una automatización es un flujo, como en n8n: un **disparador** (cuándo corre), nodos **Si** que reparten por **Sí** y por
**No**, y los **pasos** que hace Linky. **Automatizaciones** (barra lateral) abre su página: arriba **Esperan tu permiso**,
luego **Las tuyas** y **Plantillas**. **Nueva automatización**, o tocar una, abre el editor en su propia página (con su
dirección: atrás del navegador vuelve a donde estabas). Nada se abre encima del lienzo; la barra lateral se contrae para
darle todo el ancho (se abre desde su logo).

- **Arriba, una barra delgada**: **‹ Automatizaciones** (vuelve a la lista; si hay cambios sin guardar, pregunta), el
  nombre (se escribe ahí mismo), **Activa**, las pestañas **Editor** y **Corridas**, tu rol (**Usuario**, **Líder**…) con
  **Qué puede cada rol**, **Ajustes del flujo**, **Probar** y **Guardar**. Debajo, en una línea, los avisos: de qué
  plantilla viene, lo que falta o por qué un nodo tiene candado.
- **Izquierda, la paleta** (se pliega con **‹**): un buscador y los grupos **Disparadores** · **Condiciones** (el **Si**) ·
  **Azure** · **Hojas y Drive** · **Google Chat** · **Correo** · **Avisos** · **IA**, que se pliegan. Cada nodo en una
  línea; los que usan IA llevan **IA** en violeta. Lo que tu rol no permite sale con un candado: el motivo aparece al pasar
  el mouse y, al tocarlo, en la línea de avisos. Se toca (va después del nodo elegido) o se arrastra al lienzo.
- **Centro, el lienzo**, todo lo que queda de la pantalla. Cada nodo es pequeño: el ícono de su grupo con su color, su nombre
  y una línea de lo que hace. Se arrastra y se conecta uniendo el punto de la derecha de uno con el de la izquierda de otro
  (un Si tiene dos: **Sí** en verde y **No** en rojo); su **+** pone lo siguiente justo después. Un nodo puede recibir varias
  conexiones: así dos ramas se juntan en un paso común. Un flujo que no cabe se ve desde el disparador. Abajo, acercar,
  alejar, **Ver todo** (todo el flujo a la vista), **Ordenar** y ver como lista. Con el teclado: Tab llega a cada nodo,
  Enter lo abre y Supr lo quita (también una conexión elegida).
- **Derecha, los ajustes del nodo elegido**, en una columna fija que aparece solo al elegirlo (el lienzo se encoge y se
  corre para que se vean ese nodo y lo más posible del flujo) y se cierra con Esc: **Sin IA: hace siempre lo mismo** o
  **IA** con sus reglas, los **datos del disparador y de los nodos anteriores** (Número, Título, Persona, Su HU, el enlace
  del archivo, el mensaje del chat…), **Le llega de** (sus entradas, cada una con su **X**) y **Va después de** u **Otra
  entrada** (conectar sin arrastrar). **Ajustes del flujo** muestra ahí qué hace el flujo en una frase, **Aplicar sin preguntarme** y las
  fechas.

En un teléfono el flujo se ve como **Lista**: cada nodo en orden, con sus ramas **Sí** y **No** sangradas.

**Qué puede cada rol** (su propia página, desde la barra del editor).

| Qué | Usuario | Líder | Admin y dueño |
|---|---|---|---|
| Sus HU y Tasks (estado, entregar, fechas, comentar, etiquetas, Tasks bajo su HU), sus hojas, su Drive, su correo, sus avisos y Google Chat | Sí | Sí | Sí |
| **Pedirle algo a Linky** (IA) | Sí, si hay IA | Sí, si hay IA | Sí, si hay IA |
| HU y Tasks de otros; asignar a otros | No | Su equipo | Todas las personas |
| Crear y clonar sus HU | Con **Puedo crear HU** en ese proyecto; si no, se lo pide al líder | Sí | Sí |
| Cerrar HU; crear el sprint siguiente; cerrar las listas | No: se lo pide al líder | Sí | Sí |
| «Revisión Azure», informe de horas y pestañas del plan del equipo; atender solicitudes (IA) | No | Sí | Sí |
| Compartir fuera del equipo, escribirle a todo el equipo, enviar como la dirección del área | No | Sí | Sí |
| Plantillas | Usa las suyas («Para ti») | Usa todas y comparte con su equipo | Usa todas y comparte con el área |
| Cuenta del área de Google Chat | No | La conecta | La conecta |
| Cuentas de las personas, conectores de la plataforma y la IA | No | No | Sí |

**Plantillas.** Agrupadas por rol: **Para ti** y **Para líder**; cada una dice de dónde viene (**De fábrica**, **Tuya** o
**De** tu líder). **Usar** abre el editor ya lleno con la plantilla; la revisas, cambias lo que quieras y **Guardar** la
deja como tuya. Si le falta algo (una que corre una vez y su hora ya pasó, la carpeta o la hoja), queda marcado
en su nodo. Las que ya usaste dicen **Ya la usas**. Quien no tiene equipo ve las de líder con candado, para saber qué
pedirle.

- **De fábrica**: las trae Linky según tu rol (las que usan IA, con un proveedor conectado; las que leen Google Chat, con la
  cuenta del área conectada). Se usan y se duplican; no se cambian ni se borran.

  | Para ti | Para líder (además) |
  |---|---|
  | **Arrancar mis Tasks del día**, **Entregar las Tasks del día con aviso**, **Avisarme si una Task se vence**, **Avisarme si falta evidencia**, **Avisar al espacio lo que entrego**, **Recordarme si no tengo Tasks hoy**, **Mi informe de horas de la semana**, **Confirmar en mi hilo cuando digo que ya corregí**, **Avisarme cuando me mencionan en el espacio** | **Revisión Azure del equipo al espacio cada mañana**, **Responder en el hilo cuando alguien de mi equipo corrige**, **Crear el sprint siguiente y clonar las HU de mi equipo**, **Clonar mis HU al iniciar el sprint**, **Cerrar las listas para cerrar**, **Recordar a quien de mi equipo no tiene Tasks hoy**, **Informe semanal de horas del equipo al espacio**, **Atender las solicitudes que me hacen en Google Chat** |

  Con Drive, hojas y correo, cada una en su versión para la persona y para el líder:

  | Persona | Líder |
  |---|---|
  | **Mi informe de horas a una carpeta de Drive** (cada viernes, en PDF) | **Informe semanal de horas del equipo a una carpeta de Drive** (en Excel, con el enlace) |
  | **Guardar la evidencia de cada Task entregada en Drive** (PDF y su enlace comentado en la Task) | **Guardar la evidencia de lo que entrega el equipo en Drive** |
  | **Actualizar el plan del área al entregar una Task** | **Marcar en la hoja del equipo lo que entregan** |
  | **Avisarme cuando cambie una hoja** | **Avisarle a mi equipo cuando cambie una hoja** |
  | | **Crear HU desde una hoja de pedidos** (cada fila nueva sin «ID Azure»: crea la HU con el formato del área y escribe en la fila su número, título, sprint, estado y etiquetas) |

- **Tuyas**: en **Más acciones** de una automatización, **Guardar como plantilla**; o **Duplicar** una de fábrica o de tu
  líder, que abre el editor de la plantilla (su nombre arriba y su descripción en **Ajustes del flujo**). Las tuyas se usan, se
  editan, se duplican y se borran (lo creado con ellas se queda).
- **De tu líder**: un líder (o admin) elige **Compartir con mi equipo** en una suya; su equipo la ve con su nombre, la
  usa y la duplica, pero no la cambia. **Dejar de compartir** la quita a todos. Si alguien deja el equipo, deja de verla.

**Cuando (el disparador).**

| Opción | Cuándo corre |
|---|---|
| **A una hora** | **Una vez** (un día y una hora) o **Se repite** (los días de la semana que marques, a una hora). Salta los festivos de Colombia si lo dejas marcado |
| **Cambia de estado** | Cuando una HU o Task tuya (líder: también de tu equipo o de una persona) pasa a un estado, y si quieres, desde otro |
| **Me asignan o crean una** | Cuando aparece una HU o Task nueva en tu sprint: te la asignaron o la crearon |
| **Empieza o termina un sprint** | El primer o el último día de cada sprint de tu proyecto, a la hora que digas |
| **Se incumple una regla** | Cuando una Task tuya empieza a incumplir una regla del área: vencida (A1), sin fechas (A4), sin evidencia (E1) y las demás de una Task. Linky las revisa cada media hora |
| **Pasa algo en Google Chat** | Con la cuenta del área conectada: **Responden en un hilo**, **Me mencionan** o **Escriben en el espacio**; opcional, **Solo si dice** un texto. Tú miras tus hilos (los que abriste, los que te mencionan o te hablan); un líder elige también los hilos de la «Revisión Azure» y **De mi equipo** |
| **Cambia una hoja o un archivo** | Cuando cambia una hoja vinculada, un archivo de Drive (por su enlace) o algo en una carpeta. Los pasos reciben su nombre y su enlace |
| **Llega un correo** | Cuando llega a tu Gmail uno de alguien, con un texto en el asunto o con una etiqueta (al menos un filtro). Solo se lee el asunto, quién lo envía y sus etiquetas, nunca el contenido. Si el asunto trae el número de una HU o Task (`#4102`), los pasos se aplican a ella |
| **Llega una solicitud** | Solo líder, admin y owner: cuando alguien le escribe o le pide algo en Mensajes |

Los de Azure y los de Google Chat se revisan cada pocos minutos (los de Azure, en seguida si el cambio lo hizo Linky) y cada
cambio o mensaje corre una sola vez, con la HU o Task que lo disparó (en Google Chat, las que cite el mensaje, como «#4101»).
Lo que escribe Linky en el espacio no dispara nada. Los de hojas, archivos y correo van con tu Google conectado: la versión de cada hoja o archivo se mira
cada cinco minutos (cada media hora fuera de horario) y los correos llegan con lo que el puente ya lee; la primera lectura es
el punto de partida y cada cambio o correo corre una sola vez. Una automatización no escribe en la misma hoja que la dispara.

**Con cuáles HU o Tasks (en el disparador).** Con un disparador de Azure es opcional: filtra las que lo dispararon. Con
uno de hora o de sprint dice a cuáles se aplica: **Elegirlas yo** (buscas y marcas HU o Tasks) o **Las que cumplan**: qué
(HU, Tasks o las dos), de quién (tuyas; líder: de tu equipo o de una persona), con fecha (empiezan ese día, entregan ese
día, vencidas), del sprint (en curso, anterior, siguiente o uno por nombre), en estado y, en **Más condiciones**,
etiqueta, título que contiene y proyecto. Un paso que toca HU o Tasks necesita aquí al menos una condición, unas elegidas
o un **Si** antes de él.

**Si (Sí / No).** Reparte las HU o Tasks que le llegan: las que cumplen lo que mira (estado, fecha, de quién, etiqueta,
título) siguen por **Sí**; las demás, por **No**. Con **Llega un correo** o **Pasa algo en Google Chat**, en **Mira** puede
elegir el correo (quién lo envía y el asunto contienen) o el mensaje (quién escribió y qué dice): si cumple, todo sigue por
**Sí**; si no, por **No**, y lo que va después corre aunque no traiga HU ni Tasks. Cada texto es «contiene», sin importar
mayúsculas ni tildes; un mismo Si mira el correo (o el mensaje) o las HU y Tasks, no las dos. Cada salida lleva su propio
camino y una rama a la que no llega nada no corre. Dos ramas pueden juntarse en un paso común: corre una vez, después de
las dos, con lo que le llegue por cualquiera (cada HU o Task una sola vez). Sin vueltas: se conecta siempre hacia adelante.
Hasta 4 **Si** y 12 pasos por flujo.

**Los pasos.** Cada uno dice qué hace; se agregan desde la paleta y se quitan con **Quitar este paso** (o Supr).

| Grupo | Pasos |
|---|---|
| **Azure** | **Cambiar el estado**, **Entregar** (con su evidencia como comentario y sus horas reales), **Asignar**, **Mover a otro sprint**, **Cambiar fechas u horas**, **Crear una Task bajo su HU**, **Comentar**, **Poner o quitar etiquetas**; líder (o con **Puedo crear HU**): **Crear una HU** (con **CECO**, el título sale con el formato del área: consecutivo, código de servicio, CECO y tema; también **Servicio**, **Para** y, en **Más del formato**, **Código de servicio** y **Consecutivo**, escritos o tomados de la fila leída), **Clonar la HU a otro sprint** (conserva título con el sprint nuevo al final, Feature, etiquetas y persona); líder: **Cerrar**, **Crear el sprint siguiente** (sigue al último con su misma duración; si ya existe, no hace nada) y **Cerrar las listas para cerrar** (las de tu etiqueta que la «Revisión Azure» da por listas; siempre con tu permiso) |
| **Hojas y Drive** | **Poner al día mi pestaña del plan** (ver [Plan de trabajo del área](#plan-de-trabajo-del-área)), **Actualizar una hoja** (en las filas donde una columna tenga el número o el título de cada una, o en **La fila leída antes**, pone los valores que digas; la hoja o el Excel de Drive se vincula en **Conectores › Google › Hojas de cálculo**), **Leer una fila** (la que contenga un dato o **La siguiente por atender**: la primera con una columna vacía que la automatización aún no tomó, una por ejecución; sus valores quedan para los pasos siguientes), **Agregar una fila**, **Crear una pestaña desde una modelo** (en una hoja que vinculaste tú); **Crear un archivo desde una plantilla** (un Doc, una hoja o un Excel, con los textos que se cambian), **Copiar un archivo**, **Mover a una carpeta**, **Renombrar**, **Compartir**, **Subir un informe o evidencia** (tu informe de horas en Excel o PDF, la evidencia de cada Task en PDF; líder: el informe de su equipo), **Buscar un archivo y su enlace**, **Crear una carpeta**; líder: **Crear las pestañas del plan** |
| **Google Chat** | **Publicar en Google Chat** (un mensaje, o uno por HU o Task, mencionando a su persona; con un disparador de Google Chat, también en el hilo del mensaje), **Volver a revisar y responder en el hilo** (con «Responden en un hilo»); líder: **Revisión Azure del equipo** (para revisar o publicada en el espacio) |
| **Correo** | **Enviar un correo** desde tu Gmail, con un texto tuyo y, si quieres, tu informe de horas o la evidencia adjunta; líder: el informe del equipo y **Enviar como** la dirección del área (la que tiene en «Enviar como» de Gmail) |
| **Avisos** | **Recordarme**, **Escribirle a alguien** (a tu líder, a la persona de cada HU o Task, a alguien de tu equipo o, líder, a todo el equipo), **Recordar a quien no tiene Tasks hoy** (a ti o, líder, a cada quien de tu equipo, por Linky, en el espacio o las dos) e **Informe de horas de la semana** (de lunes a hoy, Azure contra Ripor y contra la jornada; tuyo o, líder, del equipo; en un aviso o en el espacio) |
| **IA** (con IA) | **Pedirle algo a Linky** (corre como un chat más, con tus permisos y tus **Reglas para la IA**); con **Llega una solicitud** o un disparador de Google Chat, **Atender la solicitud** |

En los textos, los botones **Número**, **Título**, **Estado**, **Persona** y **Su HU** ponen los datos de cada HU o Task
del flujo; en la frase del flujo se leen como «su número», «su título». Los de los nodos anteriores también: **Enlace del
archivo** y **Nombre del archivo** (de un paso de Drive), **Fila: …** (de **Leer una fila**), **Creada: …** (número, título, sprint, estado, etiquetas y enlace de lo que creó un paso de Azure anterior), **Quién escribió** y **Su
mensaje** (de un disparador de Google Chat), **Asunto del correo**. Los pasos de Azure seguidos de una misma rama van en una
sola vista previa.

**Probar.** Arma la vista previa real con lo de hoy sin escribir nada y la pinta sobre el lienzo: el disparador dice con
cuáles HU o Tasks corre, cada **Si** cuáles siguen por Sí y cuáles por No, y cada paso lo que haría (a quién le escribiría,
qué cambiaría). Al tocar un nodo, su detalle completo. Con un disparador de Azure, prueba con las que hoy cumplen las
condiciones.

**Corridas.** En una guardada, la pestaña **Corridas** lista cada vez que corrió (**Ejecutar ahora** la corre ya, si se
corre a mano). Al elegir una, el lienzo la pinta nodo por nodo: borde verde (hecho), rojo (no se pudo), ámbar (espera tu
permiso) o atenuado (no corrió o no tenía qué hacer). Debajo de la corrida, lo que hizo en palabras y, si espera,
**Permitir** y **No permitir**; al tocar un nodo, lo que hizo ese nodo. **Ver en el lienzo**, en el historial de la lista,
abre la misma pestaña.

**Ejemplo paso a paso: el viernes, entregar lo que vence y recordar lo demás.**

1. **Nueva automatización**. El lienzo empieza con el disparador; arriba, tu rol y **Qué puede cada rol**.
2. Toca el disparador: **A una hora › Se repite**, deja solo el viernes y pon la hora 17:00. En **Con cuáles HU o Tasks**:
   **Tasks**, **Mías**, **En estado: En curso**.
3. En la paleta, **Condiciones › Si (Sí / No)**: queda después del disparador. En su configuración, **Con fecha: Entregan
   ese día**.
4. Con el **Si** elegido, **Agregar por Sí** y en la paleta **Azure › Entregar**: en **Evidencia** escribe «Artefactos:»
   y toca **Título**.
5. Toca el **Si** otra vez, **Agregar por No** y **Avisos › Recordarme**: «Sigue en curso:» y toca **Número**.
6. Escribe el nombre arriba. **Ajustes del flujo** lo dice en una frase: «Cada viernes a las 17:00, menos festivos, tus
   Tasks en curso → Si entregan ese día: entregar con la evidencia «Artefactos: su título»; si no: recordarte: Sigue en
   curso: su número».
7. **Probar** pinta en cada nodo lo que haría hoy. **Ordenar** deja el Sí arriba y el No abajo. **Guardar**: queda activa
   y el editor sigue abierto, ya con su dirección; en **Corridas** verás cada vez que corra.

**Google Chat en las automatizaciones.** Se publica por el enlace del espacio (el tuyo o el que tu líder compartió), con tu
nombre arriba y, en la revisión, cada persona en su propio hilo. Con la **cuenta del área** conectada, además se lee el espacio,
se responde en el hilo de un mensaje y se menciona de verdad; la revisión del equipo sale por ella. Lo ya publicado ese día no se
repite, y si Google no confirma un envío, se detiene y lo dice: míralo en el espacio antes de repetir.

**Ejemplo paso a paso: la revisión de cada mañana y la respuesta en el hilo (líder).**

1. **Plantillas › Revisión Azure del equipo al espacio cada mañana › Usar**: días hábiles a las 8:00, sin festivos.
   **Probar** muestra cada mensaje (el de cada persona, tus listas para cerrar y «Favor no olvidar crear sus
   tareas») sin publicar nada. **Guardar**: cada mañana espera tu permiso (o, con **Aplicar sin preguntarme**,
   publica sola).
2. **Plantillas › Responder en el hilo cuando alguien de mi equipo corrige › Usar**: cuando alguien de tu equipo responde en su
   hilo («ya corregí»), Linky vuelve a revisarle y contesta ahí, mencionándole: «Quedó al día. ¡Gracias!» o «Aún falta:» con lo
   que sigue pendiente.
3. Cada persona puede usar **Confirmar en mi hilo cuando digo que ya corregí** para lo mismo sobre sí misma.

**Ejemplo: tu evidencia en Drive al entregar.** **Usar** la plantilla **Guardar la evidencia de cada Task entregada en
Drive**, pegar el enlace de tu carpeta y **Guardar**. Cuando una Task tuya pasa a Entregado, Linky arma su
evidencia en PDF (sus datos, sus comentarios de evidencia y sus enlaces), la sube a la carpeta y comenta en la Task «Evidencia
en Drive:» con el enlace. En modo Normal cada paso espera tu permiso con el nombre real del archivo y de la carpeta.

**Ejemplo (líder): el informe del equipo cada viernes.** **Usar** **Informe semanal de horas del equipo a una carpeta de
Drive** y pegar la carpeta del equipo. Agrega **Compartir** con **Todo mi equipo** (o **Enviar un correo** a quien deba recibirlo, con
el enlace del archivo en el texto). Compartir o escribir fuera de tu equipo siempre pide permiso, salvo que marques **Aplicar
sin preguntarme**.

**Permisos.**

- Los cambios en Azure se aplican sin preguntar cuando son de rutina para tu modo de permiso. Lo demás espera en
  **Esperan tu permiso**, con **Permitir** o **No permitir**; al permitirlo, siguen los pasos que faltan.
- Con **Aplicar sin preguntarme** autorizas esos cambios exactos: a su hora se aplican y Linky te avisa qué quedó. Si una
  HU o Task elegida ya no está como estaba al programarla (otro estado u otra persona), no la toca y te pregunta.
- En una hoja, Linky arma la vista previa con el antes y el después de cada celda; en modo Normal espera tu permiso.
- En Google Chat, la vista previa trae cada mensaje y dónde sale; en modo Normal espera tu permiso. **Cerrar las listas para
  cerrar** siempre lo espera.
- En Drive y en el correo, la vista previa dice los nombres reales (archivo, carpeta, a quién) y lo que se sube o se
  adjunta, ya armado: se sube exactamente eso. En modo Normal espera tu permiso. Lo que se crea, se sube o se envía lleva la
  clave de esa orden: si la misma automatización corre otra vez ese día, no duplica el archivo ni repite el correo. Si Google
  no confirma, queda «No se supo si quedó» y dice dónde mirar.
- Compartir y escribir: la persona, con su líder y sus compañeros del área (y le responde a quien le escribió); el líder,
  también con todo su equipo y fuera de él, y eso pregunta siempre, en cualquier modo, salvo con **Aplicar sin preguntarme**.
- Si un **Pedirle algo a Linky** deja una vista previa por permitir, queda en **Esperan tu permiso** con lo que hará.
- El aviso de algo que espera permiso trae **Permitir** y **No permitir**: lo decides ahí, sin abrir el panel ni el chat.
- Lo que espera tu permiso también lo puedes decidir en el chat («permite la automatización que quedó esperando»): Linky
  muestra la tarjeta con lo que hará. Si no lo decides, te lo recuerda cada 4 horas en horario laboral, hasta tres veces.
- Si editas una automatización, lo que esperaba tu permiso queda en **No permitida**: la próxima vez corre con lo nuevo.
- Cada rol hace lo suyo (ver **Qué puede cada rol**): lo que tu rol no permite sale en la paleta con candado y su motivo,
  y si llega de otra parte (una plantilla, el chat), no se guarda y el editor lo dice.
- Nada se borra solo.

**Atender lo que me piden (líder).** Con esta automatización, quien te escribe en Mensajes pide como te lo pediría a ti: crear o clonar
una HU, una Task, un cambio, una asignación, un cierre o borrar algo. Linky lo entiende, lo busca en Azure y lo deja listo; tú solo lo
apruebas. No pide fechas, criterios ni CECO: solo pregunta si no entiende qué se necesita. Si la persona corrige algo antes de que lo
apruebes, la propuesta se actualiza.

- **Qué quieres que tenga en cuenta (opcional)**: se lo dices como a alguien de tu equipo.
- **Una Task nueva en una HU abierta**: **Espera mi permiso** o **Se crea sola**. Lo demás siempre espera tu permiso.
- **De quién**: marcas personas; sin ninguna, atiende a cualquiera que te escriba.
- **Si no encuentro su cuenta en Azure**: la HU queda sin asignar o a tu nombre, y se le dice.

Necesita un proveedor de IA y tu Azure conectado. Lo que no se pudo dejar listo te queda en **Mensajes**, y el historial de la
automatización guarda cada caso.

**Reglas para la IA.** Las automatizaciones que usan IA (atender solicitudes y pedirle algo a Linky) tienen esta sección, que la IA
recibe tal cual, aparte de lo que escribe la persona:

| Parte | Qué va | Ejemplo |
|---|---|---|
| **Qué sabe** | El contexto del área: lo que la IA da por sabido y no pregunta | «Área de datos: tableros y consultas para servicio al cliente» |
| **Qué puede tocar** | Al pedirle algo a Linky, crear HU y crear Tasks; al atender lo que te piden, crear la pestaña del plan de quien pide | Con «Crear HU» apagado, el pedido no crea ninguna |
| **Formato a seguir** | Título de la HU (que diga **qué** se desarrolla), CECO, Feature, descripción, título de cada Task, filas de la hoja; en solicitudes, también sprint y etiquetas | `HU_<consecutivo>_<TIPO>_<CECO>_<NOMBRE>`, CECO 242 |

Con CECO (el de las reglas o, si no lo fijan, el que diga quien pide) y el servicio que diga, la HU sale con el formato del
área: Linky pone el consecutivo, el código de servicio, la Feature y tu etiqueta desde Azure.

Quien te escribe ve estas reglas, sin poder cambiarlas, en su chat contigo (**Reglas de tu líder para tus solicitudes**). Con **Crear la
pestaña del plan**, quien pide sin tener pestaña recibe la suya al crearse su HU o su Task.

### Automatizaciones desde el chat

Con un proveedor de IA conectado, todo lo de esta página también se pide en el chat (o en **Que Linky la cree** de la lista). Cada
cambio llega como una tarjeta en palabras, sin JSON, y se aplica con tu permiso; después, **Abrir en el editor** abre la página
de esa automatización.

| Lo que dices | Lo que hace Linky |
|---|---|
| «Créame una que me avise si una Task se vence y le escriba a mi líder» | Arma el flujo (con sus **Si** si hacen falta), lo prueba y muestra cada paso. Si una plantilla sirve, la usa. Si falta un dato (la hora, la carpeta, la hoja), lo pregunta en una sola pregunta; nunca inventa ids ni enlaces |
| «¿Qué automatizaciones tengo?», «¿qué me sirve automatizar?» | Lista las tuyas con sus pasos numerados, si están activas, la próxima vez y cómo les fue; o te propone plantillas según tu rol |
| «Cámbiale la hora a las 4», «que también me avise en Google Chat», «quítale el paso de comentar», «que solo mire las vencidas», «cámbiale las reglas para la IA» | Cambia solo eso, por su nombre. La tarjeta dice el antes → después: «Cuándo: cada viernes a las 17:00 → cada viernes a las 16:00», «Se quita: Comentar…» |
| «Pausa la del cierre», «actívala», «duplícala», «bórrala» | Pausar, activar y duplicar (la copia queda en pausa) con su tarjeta; borrar pide permiso siempre |
| «¿Qué haría ahora?», «córrela ya» | La prueba sin escribir nada, o la ejecuta |
| «¿Por qué falló mi automatización de ayer?» | Mira sus corridas, dice qué paso falló y por qué en una frase, y propone el arreglo: cambiar el dato del paso, conectar lo que falta o correrla otra vez |
| Líder: «¿qué automatizaciones de mi equipo me escriben?» | Las de tu equipo que usan tus plantillas o te escriben, con cómo les fue (solo lectura) |

**Lo que le impide correr.** Al guardarla (en el editor o en el chat) y en la lista, Linky dice todo lo que hoy no la dejaría
correr, cada cosa con su botón: **Conectar Azure** (sin conectar o con un token que no funciona), **Conectar Google**, **Vincular la hoja**,
**Conectar Google Chat**, **Corregir en el editor** (un enlace que no es de Drive) o, sin IA, **Pedírsela al admin**. Lo que tu
rol no permite no se guarda y se dice antes de permitir la tarjeta.

Lo de una sola vez también: «sube este informe a la carpeta …», «comparte la hoja con mi líder», «envíale a Laura mi informe de
horas en PDF» muestran la tarjeta con los nombres reales y se hacen con tu permiso, con las mismas reglas de rol.

**Cada automatización.**

- El interruptor la pausa o la activa. **Ejecutar ahora** la corre sin esperar su hora (no aplica a las que corren con un
  disparador de Azure ni a las de solicitud: para esas, **Probar** en el editor).
- **Más acciones**: **Abrir en el editor**, **Duplicar**, **Guardar como plantilla**, **Ver historial** y **Borrar** (pide
  confirmación).
- Cada ejecución queda con su estado: **En curso**, **Hecha**, **Espera tu permiso**, **Nada que cambiar**, **No se pudo**,
  **No corrió** o **No permitida**. **Abrir el chat** lleva a la conversación donde Linky la hizo.
- Si Linky estuvo apagado más de una hora a la hora de una automatización, no corre sola: queda en **No corrió** y decides
  si la ejecutas con **Ejecutar ahora**. Un recordatorio sí te llega, con la nota de que llegó tarde. Si se perdieron
  varias veces, queda una sola y sigue en su próxima fecha.

## Plan de trabajo del área

El plan del área es una hoja de Google o un Excel en Drive con **una pestaña por persona**: una fila de **Hito** por HU (su número va
en Observación) y, debajo, una fila de **Tarea** por Task («- Tarea: <número>. …»), con columnas de semanas donde cada celda dice
cómo va esa semana. Linky mantiene la pestaña de cada persona sin que nadie la llene a mano.

**El líder** (o admin), en **Conectores › Google › Hojas de cálculo**, vincula la hoja y abre **Plan del área**:

1. Elige la **Pestaña modelo** (la que copian las demás: títulos, una fila de Hito y una de Tarea, vacías, con su formato y sus
   fórmulas) y pulsa **Proponer formato**. Linky reconoce cada columna por su título y las semanas por S1, S2… bajo los meses.
2. Revisa **Qué columna es qué**, cómo se escriben Hito y Tarea en la columna Tipo, las **Semanas** (desde, hasta y el lunes de la
   primera) y los códigos: **1** planeado, **3** en curso, **2** terminado, **0** atrasado. **Guardar formato**.
3. En **Crear la pestaña de una persona** elige a alguien de su equipo y el nombre: Linky copia la pestaña modelo en la misma hoja y
   se la comparte. Desde la lista **Pestañas del plan** las renombra o las borra (pide confirmación). La modelo no se borra.

**Cada persona** ve **Tu pestaña del plan** con el formato que definió su líder y usa la plantilla **Mantener mi pestaña del plan**.
Con cada cambio de sus Tasks, Linky:

| Cuando | En su pestaña |
|---|---|
| Se crea una Task | Su fila bajo el Hito de su HU: usa una fila de Tarea vacía o agrega una al final del bloque, con el formato y las fórmulas de las otras; las sumas del Hito y el avance general la incluyen |
| Su HU no tiene Hito | El Hito (con el número de la HU) y sus Tareas, después del último bloque |
| Pasa a En curso, se entrega o se vence | El código en las semanas que dura, y el del Hito según sus Tareas |
| Hay una fila con el título de la Task y sin número | Le escribe la Observación con el número |

Cada cambio muestra el antes y el después y, en modo Normal, espera tu permiso; antes de escribir comprueba que las filas sigan como
se vieron y, después, que solo cambió lo aprobado (si no, lo devuelve como estaba). En tu pestaña puedes cambiar lo que quieras;
crear, renombrar o borrar pestañas es solo del líder.

## Avisos

**Avisos** (barra lateral) reúne lo que llega a tu nombre: mensajes, solicitudes, recordatorios y lo que hicieron tus
automatizaciones. **Recientes** los lista; **Marcar todo como leído** los deja leídos.

Lo que llega mientras usas Linky y los avisos cortos («Guardada.», un error) salen en una sola pila abajo a la derecha,
encima del cuadro de escribir si este ocupa la esquina (en el teléfono, abajo y de lado a lado):

- Se ven tres a la vez (dos en el teléfono); los demás quedan en **+N avisos**, que abre este panel.
- Cada uno se cierra con su **X**, y **Esc** cierra el último. Se van solos (los de éxito a los 4 segundos, los errores a
  los 8); con el mouse encima, esperan. Lo que pide tu permiso (**Permitir** / **No permitir**) y los recordatorios se
  quedan hasta que los atiendas o los cierres.
- El mismo aviso otra vez no se apila: renueva el que ya está y muestra cuántas veces llegó (×2). Los mensajes de una
  misma persona salen en uno solo, con el último.
- Un texto largo muestra dos líneas y **ver más**.

**Cómo te avisa Linky**

- **Activar notificaciones**: el navegador te pide permiso. Con las notificaciones activas, el aviso llega aunque estés
  en otra ventana, pero Linky tiene que estar abierta en alguna pestaña. Si el navegador las bloqueó, la misma sección
  explica cómo abrirlas; luego pulsa **Ya las permití**. Tampoco se apilan en el sistema: un aviso igual, o un mensaje
  nuevo de la misma persona, reemplaza al anterior.
- **Notificaciones del navegador** y **Sonido** son interruptores de este navegador. **Probar aviso** manda uno de prueba.
- Si no ves la notificación, revisa que tu sistema no esté en modo «No molestar».

**Registro diario**

- **Avisarme si me falta registrar mi día** activa el aviso, y **Hora del aviso** (por defecto 18:00, hora de Colombia)
  elige cuándo. Los días laborables, a esa hora, Linky revisa Ripor y Azure y te avisa si falta algo. Sábados, domingos
  y festivos no se exigen. Solo lee: nada se registra sin tu aprobación.
- **Días pendientes** muestra cada día con **Registrar con Linky**, que abre el chat con el pedido escrito. **Revisar
  ahora** vuelve a mirar Ripor y Azure.
- Al entrar al chat también aparece una línea («2 días por registrar · Azure»): al pulsarla ves cada día y su botón; la **X** la oculta por hoy.

**En tu equipo (CLI o MCP).** `npm run linky -- reminders` (`linky_reminders`) devuelve los días pendientes y el texto
del recordatorio. Solo lee. Para recibir el aviso cada tarde, programa esta orden desde la carpeta de Linky:

```powershell
# Windows (PowerShell, Pro o Enterprise; usa msg)
schtasks /Create /TN "LinkyRecordatorio" /SC WEEKLY /D MON,TUE,WED,THU,FRI /ST 18:00 /TR "powershell -NoProfile -Command \"Set-Location 'C:\ruta\linky'; msg $env:USERNAME (npm run --silent linky -- reminders | ConvertFrom-Json).texto\""
```

```bash
# Linux o macOS: crontab -e (en macOS, cambia notify-send por osascript -e 'display notification "'"$T"'" with title "Linky"')
0 18 * * 1-5 cd ~/linky && T=$(npm run --silent linky -- reminders | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).texto') && notify-send Linky "$T"
```

## Alertas

`npm run linky -- alerts` (o «¿tengo alertas?» en el chat) reúne:

- Ripor pendiente del día y del mes.
- Token de Azure por vencer o que dejó de funcionar.
- Tasks estancadas.
- Reglas del área sobre tu sprint que no se cumplen ([Reglas del área en Azure](#reglas-del-área-en-azure)).
- Eventos de Calendar sin clasificar.
- Navegadores de Linky huérfanos (`npm run linky -- cleanup` los cierra).

`npm run linky -- doctor` revisa cada conexión y dice el comando exacto que arregla cada problema.

## Reglas del área en Azure

El área revisa cada día tus Tasks del sprint en Azure. Linky cuida esas reglas en dos momentos:

- **Al escribir.** La vista previa de una Task (crearla, avanzarla, entregarla o moverle la entrega planeada) dice qué
  regla quedaría rota y cómo arreglarla. No deja aplicar inicio y entrega planeada en días distintos ni una entrega
  planeada fuera del sprint de la Task. Avisa, sin bloquear, si la fecha cae en fin de semana o festivo o si la HU
  padre tiene el código mal formado. Al entregar, registra la fecha de entrega real; al mover la entrega planeada, el
  inicio se mueve con ella.
- **Sobre el sprint.** `npm run linky -- report rules [--sprint "Sprint 12"]` (o «¿cumplo las reglas del área?» en el
  chat) lista cada regla con su estado y el arreglo de las que no se cumplen. Solo lee.

| Regla | Qué pide |
|---|---|
| E1 | Toda Task entregada tiene evidencia: un comentario o la descripción con un enlace, una imagen o una línea «Artefactos» (una mención a una persona no cuenta) |
| E2 | Toda Task entregada tiene fecha de entrega real y horas reales (Completed Work) |
| E5 | Toda Task entregada tiene entrega planeada (Target Date) |
| E7 | Toda Task abierta o entregada lleva la etiqueta de un líder del área |
| E8 | Cada día hábil ya pasado del sprint tiene al menos una entrega, pasada a Entregado ese mismo día |
| E10 | La fecha de entrega real coincide con el día en que la pasaste a Entregado (informativa) |
| A1 | Ninguna Task en Planeación o En Curso con la entrega planeada ya pasada |
| A3 | Ninguna Task sigue en Planeación con el inicio planeado ya pasado |
| A4 | Toda Task en Planeación o En Curso tiene inicio y entrega planeada |
| A5 | Solo las Tasks entregadas tienen fecha de entrega real |
| A7 | Cada día hábil que falta del sprint tiene al menos una Task planeada |
| A8 | Toda Task en Planeación o En Curso está en un sprint de su proyecto |
| MISMO_DIA | Inicio y entrega planeada de cada Task el mismo día |
| TARGET_SPRINT | Entrega planeada en un día hábil del sprint de la Task |
| CECO | HU titulada `HU_<consecutivo>_<TIPO>_<CECO>_<NOMBRE>`, con un solo centro de costo |

Un día hábil está al día si ese día pasaste alguna Task a Entregado en Azure (para medir cuenta el día de esa
transición). Si ese día no pasaste nada a Entregado pero tienes Tasks con entrega real ese día, el día cuenta y sale en
«Entregas registradas tarde» (E8) con una sola Task, la primera que pasaste a Entregado; sin ninguna de las dos, sale en
«días hábiles sin ninguna entrega». E10 (informativa) lista las Tasks que siguen en Entregado con la entrega real en
otro día, salvo la que ya salió como tarde; en «Listas para cerrar» van con esa nota. Las
Tasks sin sprint (A8) son las creadas o cambiadas desde el inicio del sprint actual: una Task vieja olvidada en la raíz de
otro proyecto no se reporta. Las etiquetas de líder válidas (E7) las define el administrador; en
la terminal van con `--leader-tags "NOMBRE LÍDER,OTRO LÍDER"` y, sin ellas, cuenta la etiqueta del líder de tu perfil.

### Revisión Azure del equipo (líder y admin)

`npm run linky -- report team-review` (en la web, **Revisión Azure**; en el chat, `report_team_review`) arma la
revisión que el área publica cada día en Google Chat: un mensaje por persona con lo que debe corregir, agrupado por
proyecto y sprint (y sus Tasks sin sprint), «Listas para cerrar» para cada líder (las Tasks con su etiqueta en Entregado
que cumplen todo) y el mensaje general. Cada mensaje trae su texto exacto. Un líder revisa lo que lleva su
etiqueta; el admin, el área. Se lee con tu credencial: lo que no puedes ver en Azure no aparece. Solo lee; la
publica en Google Chat la automatización (paso **Revisión Azure del equipo** con **Publicarlos en el espacio**). Con `--date` de un día pasado, Azure se lee como estaba ese día a las 11:00 de Colombia, la hora a la que el área la
publica (`--as-of YYYY-MM-DDTHH:mm` para otra hora): nada de lo que pasó después entra en la revisión. «Listas para
cerrar» incluye también las que el líder ya cerró ese mismo día. En la web, el admin anota las etiquetas de líder válidas, a quién no revisar (cuentas de
servicio, personas que ya no están) y el proyecto del área; la automatización «Revisión Azure del equipo» la arma a su
hora y deja los mensajes en su registro o los publica en el espacio, cada persona en su hilo.

## Reglas de la jornada

| Día | Horas |
|---|---|
| Lunes a jueves | 8,5 h |
| Viernes | 8 h |
| Sábado, domingo y festivos de Colombia | No se exigen |

Linky reparte las horas de la jornada entre tus Tasks según tu actividad, descuenta las reuniones que confirmaste y
suma lo ya registrado en tus otras organizaciones de Azure. Solo cuentan las reuniones que tú marcaste como de trabajo
(`calendar confirm`); pausas y charlas generales no. Si un día llevas menos horas, se registra
igual y la tarjeta te dice cuánto falta. Si en Ripor estás en varios proyectos, pídele a Linky que reparta el día («7 horas en
SGDEA y 1,5 en el otro»): arma un reporte por proyecto y los apruebas juntos.

## Preguntas frecuentes

**¿Linky escribe algo sin que yo lo apruebe?** En el modo Normal, solo lo simple y reversible; en
Acceso total, todo menos borrar. El modo lo eliges tú y cada escritura queda a la vista en el chat. Por MCP y CLI, nunca.

**¿Quién ve mis conversaciones y tokens?** Solo tú. Están cifrados por persona; el administrador gestiona cuentas y
consulta auditoría, no tu contenido ([ROLES-Y-PERMISOS.md](ROLES-Y-PERMISOS.md)).

**Mi token de Azure venció o falló.** Crea uno nuevo (Full access, 90 días) y pégalo en **Conectores →
Azure DevOps → Cambiar token** de esa organización, o con `npm run linky -- azure connect --org <url>`.

**La propuesta de horas dice «Sin Calendar».** Linky no pudo leer tu Calendar: las reuniones cuentan 0 h. Haz
`google login` en tu equipo o conecta Google en **Conectores → Google**, y pide la propuesta de nuevo.

**La ventana de `google login` no se cierra.** Google pidió confirmar tu identidad («Demuestra que eres tú»):
complétalo en esa ventana. Se cierra sola cuando Calendar carga con tu sesión.

**Una de mis cuentas de Google dice «Hay que volver a conectarla».** Su sesión venció: mientras tanto tu día sale sin sus reuniones y lo avisa. Pulsa
**Volver a conectar** en esa cuenta, en **Conectores → Google**. Las demás no se tocan.

**Tenía una segunda carpeta de datos para mi otra cuenta de Google.** Ya no hace falta: agrega esa cuenta en **Conectores → Google**. Linky no lee ni borra
esa carpeta; cuando veas las reuniones de las dos cuentas en tu día, puedes dejar de usarla.

**Google dice «Por actualizar».** Tus datos se actualizan mientras tienes Linky abierta: pulsa **Actualizar Google** y haz lo que
diga la pestaña que se abre: dejarla abierta o cerrarla.

**Google dice «Sin señal» o «Faltan permisos».** Pulsa **Volver a conectar Google** en **Conectores → Google** y deja marcadas
todas las casillas.

**¿Cómo trabajo con una hoja de cálculo?** Vincúlala con su enlace en **Conectores → Google → Hojas de cálculo** (o usa la que te
compartió tu líder) y pídelo en el chat: «pon 3 en el martes de mi fila del cronograma». Ves el antes y el después, y en **Últimos
cambios** puedes deshacerlo. Si alguien cambió la hoja entretanto, Linky se detiene y te lo dice. Un Excel (.xlsx) guardado en Drive
se vincula igual con su enlace y se edita en su sitio: queda como versión nueva del mismo archivo, con su formato, y **Últimos
cambios** muestra lo que Linky comprobó en Drive celda por celda. Puedes pedir que compruebe algo antes, como «solo si la fila 12 es
la de la Task 598070».

**Soy líder: ¿cómo comparto la hoja con mi equipo?** En esa misma sección, **Equipo**: elige la persona, la pestaña y si puede
cambiarla toda o solo las filas con su nombre. También debe tener permiso de edición en Google.

**Calendar dice que la dirección iCal ya no funciona.** Se restableció en Google Calendar: copia la nueva y
conéctala otra vez.

**¿Cómo cierro sesión o cambio mi contraseña?** En el menú de tu cuenta: **Cambiar contraseña**, **Cerrar sesión** o
**Cerrar sesión en todos los equipos**.

**Olvidé mi contraseña o mi cuenta quedó bloqueada.** En el servidor del área, pide a tu administrador una contraseña
nueva o que desbloquee tu cuenta; con la nueva entras y Linky te pide cambiarla. En tu equipo, quien lo administra genera
una inicial con `npm run web:cuentas -- clave --correo <tu correo>`. El bloqueo también vence solo.

**¿Puedo registrar un fin de semana o festivo?** Sí, si lo pides para esa fecha.

**¿Cómo borro mis datos?** Desde el menú de tu cuenta en la web (**Borrar mis datos**); qué se borra está en
[DATOS-SENSIBLES.md](DATOS-SENSIBLES.md).

**Algo no funciona.** Ejecuta `npm run linky -- doctor` (o escribe «estado» en el chat) y sigue el procedimiento de
[SOPORTE.md](SOPORTE.md).
