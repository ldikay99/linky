/**
 * Pedidos de documentos, gráficas y diagramas como los hace un modelo de verdad, con los intentos que hizo en orden. El modelo
 * simulado de evals/documentos.ts repite esos intentos y para en el primero que funciona: cada intento fallido es un error que la
 * persona esperó. Los primeros dos casos son una conversación real (datos cambiados por ficticios); los demás, los mismos tropiezos
 * con otras palabras. `bien`: lo que debe cumplir la entrega que funcionó.
 */
export type Intento = { herramienta: string; entrada: Record<string, unknown> };
export type Entrega = { herramienta: string; resultado: Record<string, unknown>; spec?: Record<string, unknown> };
export type CasoDoc = { nombre: string; pedido: string; /** Lo que ya está hecho en la conversación antes de este pedido. */ antes?: Intento[]; intentos: Intento[]; bien: (e: Entrega) => boolean };

const meses = ["Ene", "Feb", "Mar", "Abr", "May", "Jun"];
const atendidas = [{ nombre: "Atendidas", valores: [212, 245, 230, 268, 290, 312] }];
const informe = { formato: "pdf", titulo: "Solicitudes atendidas por mes", secciones: [{ titulo: "Primer semestre", bloques: [{ tipo: "grafica", grafica: "columnas", titulo: "Solicitudes atendidas", categorias: meses, series: atendidas, ejeY: "Solicitudes" }] }] };
const vidrioAMano = `<!doctype html><html><head><meta charset="utf-8"><title>Solicitudes</title><style>body{background:linear-gradient(135deg,#0b1020,#1e1b4b);color:#fff}.g{backdrop-filter:blur(14px)}.h{backdrop-filter:blur(18px)}.i{backdrop-filter:blur(22px)}</style></head><body><div class="g"><h1>Solicitudes</h1></div><div class="h">212</div><div class="i">312</div></body></html>`;
const temaDe = (e: Entrega) => (e.spec as { tema?: string } | undefined)?.tema;

export const CASOS_DOCUMENTOS: CasoDoc[] = [
  {
    nombre: "gráfica visual",
    pedido: "generame una gráfica visual de las solicitudes atendidas por mes",
    intentos: [
      { herramienta: "diagrama_crear", entrada: { formato: "png", titulo: "Solicitudes atendidas por mes", clase: "barras", categorias: meses, series: atendidas } },
      { herramienta: "documento_crear", entrada: { formato: "pdf", titulo: "Solicitudes atendidas por mes", secciones: [{ titulo: "Primer semestre", bloques: [{ tipo: "grafica", grafica: "columnas", titulo: "Solicitudes atendidas", categorias: meses, series: atendidas, unidad: "solicitudes" }] }] } },
      { herramienta: "documento_crear", entrada: informe },
    ],
    bien: (e) => (e.herramienta === "diagrama_crear" || e.herramienta === "documento_crear") && JSON.stringify(e.spec ?? {}).includes('"grafica"'),
  },
  {
    nombre: "más estilo, tipo glass",
    pedido: "metele más estilo, tipo glass",
    antes: [{ herramienta: "documento_crear", entrada: informe }],
    intentos: [
      { herramienta: "documento_cambiar", entrada: { cambios: [{ accion: "poner", en: "doc", valores: { estilo: "glass" } }] } },
      { herramienta: "documento_cambiar", entrada: { cambios: [{ accion: "poner", en: "doc", valores: { tema: "glass" } }] } },
      { herramienta: "documento_cambiar", entrada: { cambios: [{ accion: "poner", en: "doc", valores: { paleta: "glass" } }] } },
      { herramienta: "documento_cambiar", entrada: { cambios: [{ accion: "poner", en: "doc", valores: { plantilla: "glass" } }] } },
      { herramienta: "archivo_crear", entrada: { nombre: "solicitudes-glass.html", contenido: vidrioAMano } },
    ],
    bien: (e) => e.herramienta === "documento_cambiar" && temaDe(e) === "vidrio",
  },
  {
    nombre: "modo oscuro dicho como estilo suelto",
    pedido: "ponlo en modo oscuro",
    antes: [{ herramienta: "documento_crear", entrada: informe }],
    intentos: [{ herramienta: "documento_cambiar", entrada: { estilo: "dark" } }],
    bien: (e) => temaDe(e) === "oscuro",
  },
  {
    nombre: "una página web moderna con paleta en palabras",
    pedido: "hazlo como página web moderna, con colores azules",
    intentos: [{ herramienta: "documento_crear", entrada: { ...informe, formato: "html", plantilla: "moderna", paleta: "azul" } }],
    bien: (e) => temaDe(e) === "vidrio" && (e.spec as { paleta?: string }).paleta === "azules",
  },
  {
    nombre: "torta dicha en inglés y campos de más",
    pedido: "una torta con la participación por sede",
    intentos: [{ herramienta: "documento_crear", entrada: { formato: "docx", titulo: "Participación por sede", secciones: [{ titulo: "Sedes", bloques: [{ tipo: "grafica", tipoGrafica: "pie", categorias: ["Norte", "Centro", "Sur"], series: [{ nombre: "Participación", valores: [45, 35, 20] }], icono: "pastel", animacion: true }] }] } }],
    bien: (e) => JSON.stringify(e.spec).includes('"grafica":"torta"'),
  },
  {
    nombre: "diagrama de flujo dicho como flujograma",
    pedido: "un flujograma de la aprobación",
    intentos: [{ herramienta: "diagrama_crear", entrada: { titulo: "Aprobación", clase: "flujograma", nodos: [{ id: "a", texto: "Recibir" }, { id: "b", texto: "¿Completa?", forma: "decision" }, { id: "c", texto: "Aprobar" }], enlaces: [{ de: "a", a: "b" }, { de: "b", a: "c", texto: "Sí" }] } }],
    bien: (e) => JSON.stringify(e.spec).includes('"clase":"flujo"'),
  },
  {
    nombre: "presentación con plantilla dicha en palabras",
    pedido: "una presentación con estilo glass del semestre",
    intentos: [{ herramienta: "presentacion_crear", entrada: { formato: "html", titulo: "Semestre", plantilla: "glass", diapositivas: [{ titulo: "Atendimos más cada mes", grafica: { grafica: "lineas", categorias: meses, series: atendidas, unidad: "solicitudes" } }] } }],
    bien: (e) => temaDe(e) === "vidrio",
  },
];
