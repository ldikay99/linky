/**
 * Lo que lee el modelo para trabajar con documentos: una herramienta por clase de contenido (texto, hojas, presentaciones), una para
 * cambiar lo ya hecho y otra para leerlo. Esquemas a mano, planos y sin uniones, para que cualquier proveedor los entienda, y
 * cortos: cada palabra viaja en cada mensaje que los lleva. La validación de verdad está en spec.ts.
 */
import { PALETTE_NAMES } from "../../shared/colors.js";
import { DIAGRAM_KINDS, NODE_SHAPES } from "../../shared/diagram/index.js";
import { CHART_KINDS, CROPS, DOC_FORMATS, FONTS, SLIDE_LAYOUTS, LABEL_KINDS, LEGENDS, TEMAS } from "../../shared/documents.js";
import { ACTIONS } from "./change.js";
import { SPEC_KEYS } from "./spec.js";

const str = (description?: string) => ({ type: "string", ...(description ? { description } : {}) });
const int = (description: string) => ({ type: "integer", description });
const num = (description: string) => ({ type: "number", description });
const bool = (description: string) => ({ type: "boolean", description });
const pick = (values: readonly string[], description?: string) => ({ type: "string", enum: [...values], ...(description ? { description } : {}) });
const list = (items: unknown, description?: string) => ({ type: "array", items, ...(description ? { description } : {}) });
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });

const FORMAT = ["texto", "entero", "decimal", "moneda", "porcentaje", "fecha"];
const ALIGN = ["izquierda", "centro", "derecha"];
const color = { type: "string" };

const column = object({ titulo: str(), formato: pick(FORMAT, "porcentaje: fracción (0,153 = 15,3 %); fecha: AAAA-MM-DD. Si falta, se deduce."), decimales: int("0 a 6."), alinear: pick(ALIGN) }, ["titulo"]);
const cell = { anyOf: [{ type: "string" }, { type: "number" }] };
const rows = list(list(cell), "Una celda por columna, en orden; los números como número.");
const tableProps = {
  titulo: str("Título corto."),
  columnas: list(column),
  filas: rows,
  totales: bool("Con fila de totales al final; si no la mandas en filas, se agrega con sus sumas."),
  fuente: str("De dónde salen los datos."),
};

/** Cómo se ve una gráfica (igual en documentos, diapositivas y hojas). */
const look = {
  grafica: pick(CHART_KINDS, "columnas: verticales; barras: horizontales; combinada: columnas con líneas; cascada: aumentos y disminuciones; histograma: datos sueltos en una serie; dispersion: pares x, valores."),
  titulo: str("Título corto."),
  apilada: bool("Series apiladas."),
  porcentual: bool("Apiladas al 100 %."),
  orden: pick(["mayor", "menor", "nombre", "original"], "Orden de las categorías."),
  colores: list(color, "Por nombre o #RRGGBB: uno por serie, o uno por punto si hay una serie."),
  paleta: pick(PALETTE_NAMES, "Juego de colores; grises: sin colores."),
  leyenda: pick(LEGENDS),
  etiquetas: pick([...LABEL_KINDS, "no"], "Qué se escribe sobre cada punto."),
  formato: pick(FORMAT, "De los valores."),
  decimales: int("0 a 6."),
  ejeX: str("Nombre del eje."),
  ejeY: str("Nombre del eje, con su unidad."),
  ejeY2: str("Nombre del segundo eje."),
  minimo: num("Del eje de valores."),
  maximo: num("Del eje de valores."),
  cuadricula: bool("false: sin líneas de fondo."),
  intervalos: int("Cuántos, en un histograma."),
  totales: list({ type: "string" }, "Cascada: categorías que son un total."),
  ancho: num("Centímetros."),
  alto: num("Centímetros."),
  alinear: pick(ALIGN),
  fuente: str("De dónde salen los datos."),
};
const series = object({ nombre: str(), valores: list({ type: "number" }, "Uno por categoría."), x: list({ type: "number" }, "Dispersión: la x de cada valor."), tipo: pick(["columnas", "lineas", "areas"], "En una combinada."), eje2: bool("Usa el segundo eje."), color }, ["nombre", "valores"]);
const chartProps = { ...look, categorias: list({ type: "string" }), series: list(series) };
const sheetChart = object(
  {
    ...look,
    categorias: str("Letra de su columna, por ejemplo A (en una dispersión, la x)."),
    series: list({ type: "string" }, "Letras de las columnas con valores."),
    lineas: list({ type: "string" }, "Combinada: cuáles van como línea."),
    segundoEje: list({ type: "string" }, "Combinada: cuáles usan el segundo eje."),
    hoja: str("Nombre de la hoja de los datos, si es otra."),
    desde: int("Primera fila de datos (por defecto 2)."),
    hasta: int("Última (por defecto la última sin totales)."),
    ubicacion: str("Celda de la esquina, por ejemplo H2 (por defecto, junto a la tabla)."),
  },
  ["grafica", "categorias", "series"],
);

const node = object({ id: str("Corto y único, por ejemplo aprobar."), texto: str(), forma: pick(NODE_SHAPES), detalle: str("Segunda línea: cargo, responsable…"), grupo: str("Id de su carril o grupo."), color, campos: list({ type: "string" }, "De una entidad."), inicio: str("AAAA-MM-DD (Gantt y línea de tiempo)."), fin: str(), avance: num("0 a 100, en un Gantt.") }, ["id", "texto"]);
const link = object({ de: str("Id."), a: str("Id."), texto: str("Sobre la flecha: Sí, No…"), punteada: bool("Respuesta u opcional."), deCard: str("Cardinalidad del lado de: 1, N, 0..1."), aCard: str(), sinFlecha: { type: "boolean" }, color }, ["de", "a"]);
const diagramProps = {
  clase: pick(DIAGRAM_KINDS),
  titulo: str(),
  direccion: pick(["abajo", "derecha"], "Si no la pide, se elige la que mejor se lee."),
  nodos: list(node),
  enlaces: list(link, "En una secuencia, los mensajes en orden; en un organigrama o mapa mental, de jefe o idea a quien cuelga."),
  grupos: list(object({ id: str(), texto: str(), color }, ["id", "texto"]), "Carriles, capas o fases, en orden."),
  ancho: num("Centímetros."),
  alto: num("Centímetros."),
  alinear: pick(ALIGN),
  fuente: str(),
};
const imageProps = { archivo: str("Id de la imagen (un adjunto de la conversación)."), ancho: num("Centímetros."), alto: num("Centímetros."), alinear: pick(ALIGN), alrededor: bool("El texto corre al lado de la imagen."), recorte: pick(Object.keys(CROPS)), pie: str("Texto debajo."), alt: str("Qué se ve, para quien no la ve.") };
/** Dentro de un documento, un diagrama se escribe igual que en diagrama_crear: aquí solo se nombra para no repetir su descripción. */
const anyList = (description: string) => list({ type: "object", additionalProperties: true }, description);
const embedded = { ...imageProps, clase: pick(DIAGRAM_KINDS, "De un diagrama."), direccion: pick(["abajo", "derecha"]), nodos: anyList("Diagrama: {id, texto, forma, detalle, grupo, color…} como en diagrama_crear."), enlaces: anyList("Diagrama: {de, a, texto…}."), grupos: anyList("Diagrama: {id, texto}.") };
/** Trae una figura ya hecha en vez de describirla otra vez. */
const from = str("Id de un diagrama, gráfica o tabla ya hechos en la conversación: se copia tal cual y no hace falta nada más.");

/** Lo que es de todo el documento. */
const common = {
  titulo: str("Título del documento."),
  nombre: str("Nombre del archivo, con espacios y tildes (por defecto, el título)."),
  subtitulo: str(),
  idioma: pick(["es", "en"], "De sus rótulos (autor, página, fuente), números y fechas: el del contenido."),
  colorPrincipal: str("De títulos y encabezados, por nombre o #RRGGBB."),
  colores: list(color, "De las gráficas."),
  paleta: pick(PALETTE_NAMES, "Colores de las gráficas."),
  letra: pick(FONTS),
  tema: pick(TEMAS, "Fondo del documento en PDF y HTML: oscuro, o vidrio (degradado oscuro con tarjetas translúcidas, para «glass», «moderno», «más estilo»). En los demás formatos queda claro."),
  autoria: bool("false: sin autor ni fecha."),
};
const page = { orientacion: pick(["vertical", "horizontal"]), paginasMax: int("Páginas como máximo, si lo pide: la letra y los espacios se ajustan.") };

const block = object(
  {
    tipo: pick(["parrafo", "subtitulo", "lista", "tabla", "grafica", "diagrama", "imagen", "firmas", "salto"], "salto: de página."),
    texto: str("De un párrafo o subtítulo. Admite **negrita**, *cursiva* y [enlace](https://…)."),
    estilo: pick(["normal", "destacado", "nota"], "De un párrafo: destacado y nota van en recuadro."),
    items: list({ type: "string" }, "De la lista."),
    ordenada: bool("Lista numerada."),
    de: from,
    ...embedded,
    firmantes: list(object({ nombre: str(), cargo: str(), fecha: str(), firma: str("Id de la imagen de su firma, solo si la persona la entregó; sin ella queda la línea para firmar.") }), "De un bloque de firmas."),
    ...chartProps,
    ...tableProps,
    // Comparten nombre en la tabla (¿la última fila suma?) y en la cascada (qué categorías son total).
    totales: { description: "Tabla: true para una fila de totales al final (si no la mandas, se agrega con sus sumas). Cascada: lista de las categorías que son un total.", anyOf: [{ type: "boolean" }, { type: "array", items: { type: "string" } }] },
    alinear: pick([...ALIGN, "justificado"]),
  },
  ["tipo"],
);
const sections = list(object({ titulo: str(), bloques: list(block) }, ["titulo", "bloques"]));
const sheet = object(
  {
    nombre: str("Hasta 31 caracteres."),
    columnas: list(column, "Forman la fila 1."),
    filas: rows,
    totales: tableProps.totales,
    formulas: list(object({ celda: str("Por ejemplo B7 (los datos empiezan en la fila 2)."), formula: str("Como SUM(B2:B6) o B2*C2. Funciones: SUM, AVERAGE, MIN, MAX, COUNT, ROUND, ABS e IF.") }, ["celda", "formula"])),
    estilos: list(
      object({ celdas: str("Un rango con todo lo de en medio (A2:D2), una columna (D:D) o celdas sueltas con comas (C2,C5)."), valor: { description: "Solo las celdas que dicen esto; sirve para el color de cada estado.", anyOf: [{ type: "string" }, { type: "number" }] }, fondo: str("Color por nombre o #RRGGBB."), color: str("De la letra; sin él, la que se lee sobre el fondo."), negrita: { type: "boolean" } }, ["celdas"]),
      "Colores y negrita de las celdas. Los títulos y la fila de totales ya van resaltados.",
    ),
    graficas: list(sheetChart, "Gráficas de Excel con los datos de la hoja."),
    dibujos: anyList("Imágenes {tipo: imagen, archivo, ancho, ubicacion} y diagramas {tipo: diagrama, clase, nodos, enlaces, ubicacion}."),
  },
  ["nombre", "columnas", "filas"],
);
const points = list({ type: "string" });
const slide = object(
  {
    diseno: pick(SLIDE_LAYOUTS, "Varíalos: agenda (temas en puntos), dos_columnas, comparacion, cifra (números grandes), cita, imagen (la foto llena la lámina), cierre. Por defecto contenido. La primera es la portada."),
    titulo: str("Una idea por diapositiva, como conclusión y no como tema."),
    subtitulo: str(),
    puntos: list({ type: "string" }, "Cortos, de 3 a 5."),
    columnas: list(object({ titulo: str(), texto: str(), puntos: points, color }), "2 o 3: antes y después, opción A y B."),
    cifras: list(object({ valor: str("Como se lee: 38 %, $2,4 M."), texto: str("Qué significa."), nota: str(), color }, ["valor", "texto"]), "1 a 6."),
    cita: object({ texto: str(), autor: str() }, ["texto"]),
    conclusion: str("Lo que hay que llevarse, debajo de una gráfica, tabla o diagrama."),
    tabla: object(tableProps, ["columnas", "filas"]),
    grafica: { type: "object", additionalProperties: true, description: `Como en hoja_crear pero con sus datos: {grafica: ${CHART_KINDS.join(" | ")}, categorias, series: [{nombre, valores}], etiquetas, colores, orden, ejeY, fuente…}.` },
    diagrama: { type: "object", additionalProperties: true, description: "{clase, nodos, enlaces, grupos, direccion} como en diagrama_crear, o {de: id} para traer uno ya hecho." },
    imagen: object(imageProps, ["archivo"]),
    notas: str("Lo que dirá quien presenta."),
  },
  ["titulo"],
);

const RULES =
  "Los datos salen de la persona o de las herramientas: no inventes cifras ni rellenes huecos; si falta uno, pregúntalo, y pon la fuente cuando aplique. " +
  "La interfaz muestra la tarjeta con su vista previa, Ver y Descargar: no repitas el contenido en el chat; di en una o dos líneas qué incluye, con el tamaño que devuelve la herramienta.";

export const DOCUMENT_TOOLS: Array<{ name: string; description: string; schema: Record<string, unknown> }> = [
  {
    name: "documento_crear",
    description: `Crea un documento de texto (informe, carta, acta, propuesta, manual) en Word (docx), PDF, texto (txt), Markdown (md), página web (html), RTF u OpenDocument (odt), con tablas y gráficas. Una gráfica es un bloque: {"tipo": "grafica", "grafica": "columnas", "titulo": "…", "categorias": ["Ene", "Feb"], "series": [{"nombre": "Ventas", "valores": [12, 15]}], "ejeY": "Millones"}. El aspecto va en tema (claro, oscuro, vidrio) y paleta. Para uno que ya existe, aquí o en otro chat, también en otro formato, usa documento_cambiar. ${RULES}`,
    schema: object({ formato: pick(["docx", "pdf", "odt", "txt", "md", "html", "rtf"], "El que pida; si no dice, docx."), ...common, ...page, portada: object({ detalle: list({ type: "string" }, "Líneas bajo el título: para quién, periodo…") }), secciones: sections }, ["formato", "titulo", "secciones"]),
  },
  {
    name: "hoja_crear",
    description: `Crea una hoja de cálculo o unos datos: Excel (xlsx) con formatos, fórmulas y gráficas, OpenDocument (ods), o CSV, TSV, JSON, JSON por líneas (jsonl) y XML. Para una que ya existe, aquí o en otro chat, también en otro formato, usa documento_cambiar. ${RULES}`,
    schema: object({ formato: pick(["xlsx", "ods", "csv", "tsv", "json", "jsonl", "xml"], "El que pida; si no dice, xlsx."), ...common, hojas: list(sheet), separador: pick([",", ";", "\t"], "Solo csv.") }, ["formato", "titulo", "hojas"]),
  },
  {
    name: "presentacion_crear",
    description: `Crea una presentación en PowerPoint (pptx), PDF, OpenDocument (odp) o página web (html: un solo archivo que se pasa con teclado o dedo, se acomoda al celular y abre sin internet): portada, agenda, secciones, columnas, comparaciones, cifras grandes, citas, gráficas, diagramas, imágenes, cierre y notas del orador. Una idea por lámina y poco texto: lo demás va en notas. Si devuelve avisos, corrígelos con documento_cambiar antes de responder. Para una que ya existe, aquí o en otro chat, también en otro formato, usa documento_cambiar. ${RULES}`,
    schema: object({ formato: pick(["pptx", "pdf", "html", "odp"], "Si no dice, pptx."), plantilla: str("Id de una presentación o plantilla que subió la persona: las láminas salen con su diseño."), ...common, diapositivas: list(slide) }, ["formato", "titulo", "diapositivas"]),
  },
  {
    name: "diagrama_crear",
    description: `Dibuja un diagrama: de flujo, con carriles, de secuencia, entidad-relación, organigrama, línea de tiempo, Gantt, mapa mental o arquitectura. Describes los nodos y sus relaciones; la herramienta lo acomoda y lo muestra en el chat, y la persona lo descarga como imagen o PDF. Ejemplo: {"clase": "flujo", "titulo": "Aprobación", "nodos": [{"id": "a", "texto": "Recibir"}, {"id": "b", "texto": "¿Completa?", "forma": "decision"}], "enlaces": [{"de": "a", "a": "b"}]}. Una gráfica de datos (barras, líneas, torta) como imagen: grafica, categorias y series en vez de clase y nodos. Para ponerlo en un documento, documento_cambiar con agregar y «de». ${RULES}`,
    schema: object({ formato: pick(["png", "jpg", "webp", "svg", "pdf", "docx", "pptx"], "Si no dice, png."), nombre: str("Nombre del archivo."), ...diagramProps, grafica: pick(CHART_KINDS, "Solo si es una gráfica de datos, con categorias y series."), categorias: list({ type: "string" }), series: list(series), colorPrincipal: common.colorPrincipal, paleta: common.paleta, letra: common.letra, idioma: common.idioma }, ["titulo"]),
  },
  {
    name: "documento_cambiar",
    description:
      "Cambia un documento de esta conversación o de otro chat, creado aquí o subido por la persona (Word, Excel, PowerPoint, también los de antes de 2007; OpenDocument, HTML, CSV, código y texto), sin volver a escribirlo: solo lo que se pide; lo demás queda igual. Más estilo, «glass» u oscuro: {\"tema\": \"vidrio\"} u \"oscuro\" (fondo oscuro en PDF y HTML), y paleta. Sirve para el tipo, los colores, el orden o el tamaño de una gráfica, textos, filas, celdas, secciones, hojas o diapositivas, para pasarlo a otro formato (con «formato»), para sacar una gráfica, tabla o diagrama como imagen (formato png con «solo») y para volver a una versión anterior (con «volver»). " +
      "Cada llamada crea una versión nueva y conserva la anterior; junta en una sola todos los cambios del pedido. Las piezas se nombran con la referencia del «esquema» que devuelven estas herramientas (doc, s2, s2.b3, h1, h1.g1, d4, d4.grafica) o con su título. En un archivo subido, lee antes su esquema con documento_leer: p3, t1, i1 en Word; h1, h1!B2:C9 y h1.g1 en Excel, con las filas y columnas de la hoja; d3, d3.c1 y d3.t1 en PowerPoint; d3, d3.t1 y d3.i1 en una presentación HTML, o t4 e i1 en una página; l12 en un texto.",
    schema: object({
      id: str("Id del documento; sin él, el último de la conversación. El de otro chat lo da memoria_buscar."),
      cambios: list(
        object(
          {
            accion: pick(ACTIONS, "poner: cambia campos de una pieza. quitar. agregar. mover. reemplazar: un texto por otro. celdas: valores sueltos. ordenar: las filas."),
            en: str("La pieza; sin ella, todo el documento. En agregar: dentro de qué o junto a qué."),
            valores: {
              type: "object",
              additionalProperties: true,
              description: `Según la acción. poner: los campos que cambian, con los nombres de las herramientas de crear (null quita uno). De una gráfica: ${SPEC_KEYS.look.filter((k) => k !== "fuente").join(", ")}; grafica es una de ${CHART_KINDS.join(", ")}; paleta, una de ${PALETTE_NAMES.join(", ")}; ancho y alto en cm. De un texto de un archivo subido: texto, negrita, cursiva, subrayado, color, tamano, letra, alinear, estilo. De unas celdas de Excel (en: h1!B2:B9), eso y fondo, formato o ancho; de su hoja: nombre, congelar, filtro. De una lámina: titulo, notas. De doc en un HTML subido: titulo y colores, {"#1F5FA8": "verde"} con los que da su esquema. De doc: titulo, idioma (cámbialo si traduces el contenido), colorPrincipal, paleta, letra, orientacion, paginasMax, autoria. agregar: la pieza nueva completa (una hoja para llevarle una gráfica es solo {\"nombre\"}), o {"filas": [[…]], "lugar": fila}, o {"columna": {"titulo"}, "datos": […] o "formula": la de la fila 2, "lugar": letra}; una imagen: {"tipo": "imagen", "archivo": id, "alinear", "ancho", "alrededor", "pie"}; la firma que entregó la persona, sea foto o dibujo: {"tipo": "firma", "firma": id}, que le quita el papel del fondo y la deja del tamaño de una firma sobre su línea (como «imagen» saldría la foto entera); una pieza de otro documento o un diagrama ya hecho: {"de": id}; un paso de un diagrama: en = el nodo de al lado (s1.b1.aprobar), {"nodo": {"texto", "forma"}}, y las flechas se reacomodan; una flecha: {"enlace": {"de", "a", "texto"}}. quitar: nada, o {"filas": [3]}, o {"columnas": ["C"]}. celdas: {"B3": 25, "C3": "=A3*2"}. ordenar: {"columna": "B", "orden": "mayor"}.`,
            },
            a: str("A dónde va lo que se mueve: junto a qué pieza o dentro de cuál."),
            antes: bool("En agregar y mover: antes de esa pieza, no después."),
            buscar: str("En reemplazar."),
            reemplazo: str("En reemplazar."),
          },
          ["accion"],
        ),
      ),
      formato: pick(DOC_FORMATS, "Entrega el documento en este formato. Una imagen subida pasa a png, jpg o webp."),
      solo: str("Entrega únicamente esta pieza (s1.b2, h1.g1), por ejemplo como imagen."),
      volver: int("Cuántas versiones atrás: 1 es la anterior."),
      nombre: str("Nombre nuevo del archivo."),
      tema: common.tema,
      paleta: common.paleta,
    }),
  },
  {
    name: "archivo_crear",
    description: "Entrega código, configuración, un registro o datos en un archivo de texto con su extensión de verdad (py, js, ts, sql, yaml, css, json, log, ics…), tal como lo escribes. Se descarga y se ve como texto (un .html, como página aislada y sin guiones); no se ejecuta. Un informe o una gráfica con estilo no se escriben a mano aquí: documento_crear, con tema «vidrio» u «oscuro». Para cambiarlo después, documento_cambiar.",
    schema: object({ nombre: str("Con su extensión: consulta.sql."), contenido: str("El archivo completo.") }, ["nombre", "contenido"]),
  },
  {
    name: "correo_crear",
    description: "Escribe un correo como borrador descargable (.eml), con sus adjuntos: la persona lo abre en su programa de correo, lo revisa y lo envía ella. No envía nada. Con «id» cambia un borrador hecho aquí o parte de un correo que subió la persona, y solo va lo que cambia.",
    schema: object({
      id: str("De un borrador o correo de la conversación, para partir de él."),
      para: list({ type: "string" }, "Direcciones que dio la persona o que están en sus datos; no las inventes. Sin ellas, el borrador queda sin destinatario."),
      cc: list({ type: "string" }),
      cco: list({ type: "string" }, "Copia oculta."),
      asunto: str(),
      texto: str("El cuerpo. Párrafos separados por una línea en blanco; admite listas, **negrita** y [enlace](https://…)."),
      adjuntos: list({ type: "string" }, "Ids de archivos de la conversación."),
      nombre: str("Nombre del archivo (por defecto, el asunto)."),
    }),
  },
  {
    name: "documento_leer",
    description: "Lee un documento de esta conversación o de otro chat (con su id), creado aquí o subido, para cambiarlo: su esquema (las referencias que usa documento_cambiar), sus versiones y, con «en», el contenido completo de unas piezas.",
    schema: object({ id: str("Id del documento; sin él, el último de la conversación."), en: list({ type: "string" }, "Referencias a leer completas, por ejemplo s1.b2 o h1; doc: todo.") }),
  },
  {
    name: "pdf_cambiar",
    description:
      "Trabaja un PDF (subido o creado aquí) o convierte fotos en PDF, sin cambiar lo que dice: unir, dividir, dejar, quitar, ordenar o girar páginas, y poner encima un texto, un sello, una marca de agua, números de página, una imagen o la firma que entregó la persona. Para cambiar su texto, léelo y rehazlo con documento_crear, y di que el diseño cambia.",
    schema: object(
      {
        id: str("Id del PDF o de la imagen; sin él, el último documento de la conversación."),
        nombre: str("Nombre del archivo nuevo."),
        pasos: list(
          object(
            {
              accion: pick(["unir", "dividir", "dejar", "quitar", "ordenar", "girar", "poner"]),
              paginas: list({ type: "integer" }, "Desde 1. Sin ellas, todas."),
              archivos: list({ type: "string" }, "En unir: ids de PDF o imágenes, en orden."),
              despues: int("En unir: tras qué página (0: al principio)."),
              cada: int("En dividir: páginas por archivo."),
              partes: { type: "array", items: { type: "array", items: { type: "integer" } }, description: "En dividir: las páginas de cada archivo." },
              grados: int("En girar: 90 a la derecha, -90 a la izquierda, 180."),
              tipo: pick(["texto", "sello", "marca_de_agua", "numeros", "imagen", "firma"], "En poner."),
              texto: str("En números: «{n} de {total}»."),
              archivo: str("Id de la imagen."),
              firma: str("Id de la foto o el dibujo de la firma que entregó la persona: se le quita el fondo. Va con sobre."),
              sobre: str("Encima de este texto de la página, por ejemplo el nombre bajo la línea de firma."),
              lugar: str("arriba, abajo o centro, con izquierda o derecha. Un sello va por defecto arriba a la derecha, donde no tapa el texto."),
              x: { type: "number", description: "cm desde la izquierda." },
              y: { type: "number", description: "cm desde arriba." },
              ancho: { type: "number", description: "cm." },
              tamano: { type: "number", description: "De la letra, en puntos." },
              color: str(),
            },
            ["accion"],
          ),
        ),
      },
      ["pasos"],
    ),
  },
];

const props = (o: { properties: Record<string, unknown> }) => Object.keys(o.properties);
/** Los campos que describe el esquema del modelo, por nivel, para comprobar que no se desfasa de la validación. */
export const MODEL_KEYS = {
  doc: [...new Set(DOCUMENT_TOOLS.filter((t) => ["documento_crear", "hoja_crear", "presentacion_crear"].includes(t.name)).flatMap((t) => props(t.schema as { properties: Record<string, unknown> })))].filter((k) => k !== "plantilla"), // la plantilla es de la herramienta, no del documento
  column: props(column),
  table: Object.keys(tableProps),
  chart: Object.keys(chartProps),
  series: props(series),
  diagram: Object.keys(diagramProps),
  node: props(node),
  link: props(link),
  image: Object.keys(imageProps),
  sheet: props(sheet),
  sheetChart: props(sheetChart),
  slide: props(slide),
  section: ["titulo", "bloques"],
  block: props(block),
};
