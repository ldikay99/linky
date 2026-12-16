/** Documentos de ejemplo con datos ficticios, los mismos para las pruebas de cada formato y las de la interfaz. */

export const AUTHOR = "Jonathan Contreras";
export const TODAY = "2026-12-16";

const regions = ["Norte", "Sur", "Oriente", "Occidente"];
const table = {
  tipo: "tabla",
  titulo: "Ventas por región",
  columnas: [{ titulo: "Región" }, { titulo: "Enero", formato: "moneda", decimales: 0 }, { titulo: "Febrero", formato: "moneda", decimales: 0 }, { titulo: "Marzo", formato: "moneda", decimales: 0 }, { titulo: "Variación", formato: "porcentaje" }],
  filas: [
    ["Norte", 12500000, 13200000, 14800000, 0.184],
    ["Sur", 9800000, 10400000, 12100000, 0.235],
    ["Oriente", 7600000, 7100000, 6900000, -0.092],
    ["Occidente", 8800000, 9100000, 9400000, 0.068],
  ],
  fuente: "Datos de ejemplo",
};
const columns = { tipo: "grafica", grafica: "columnas", titulo: "Ventas por región y mes", categorias: regions, series: [{ nombre: "Enero", valores: [12.5, 9.8, 7.6, 8.8] }, { nombre: "Febrero", valores: [13.2, 10.4, 7.1, 9.1] }, { nombre: "Marzo", valores: [14.8, 12.1, 6.9, 9.4] }], ejeY: "Millones de pesos", fuente: "Datos de ejemplo" };
const line = { tipo: "grafica", grafica: "lineas", titulo: "Ventas totales", categorias: ["Ene", "Feb", "Mar", "Abr", "May", "Jun"], series: [{ nombre: "Total", valores: [38.7, 39.8, 43.2, 41.0, 45.5, 47.1] }], etiquetas: true };
const pie = { tipo: "grafica", grafica: "torta", titulo: "Participación", categorias: regions, series: [{ nombre: "Participación", valores: [38, 28, 16, 18] }] };
const bars = { tipo: "grafica", grafica: "barras", titulo: "Pedidos", categorias: ["A", "B", "C"], series: [{ nombre: "2025", valores: [4, 7, 3] }, { nombre: "2026", valores: [5, 6, 8] }], apilada: true };
const areas = { tipo: "grafica", grafica: "areas", titulo: "Acumulado", categorias: ["1", "2", "3", "4"], series: [{ nombre: "X", valores: [1, 3, 2, 5] }, { nombre: "Y", valores: [2, 2, 3, 1] }] };

const sections = [
  {
    titulo: "Resumen",
    bloques: [
      { tipo: "parrafo", texto: "Las ventas crecieron **12,4 %** frente al trimestre anterior, impulsadas por la región *Norte*." },
      { tipo: "lista", items: ["Norte lidera con 38 %", "Sur crece más rápido", "Oriente cae por inventario"] },
      { tipo: "lista", items: ["Primero", "Segundo"], ordenada: true },
      { tipo: "parrafo", texto: "Dato a confirmar con finanzas.", estilo: "destacado" },
      table,
      columns,
    ],
  },
  { titulo: "Tendencia", bloques: [{ tipo: "subtitulo", texto: "Evolución mensual" }, line, pie, bars, areas] },
];

const sheet = {
  nombre: "Ventas",
  columnas: [{ titulo: "Región" }, { titulo: "Enero", formato: "moneda", decimales: 0 }, { titulo: "Febrero", formato: "moneda", decimales: 0 }, { titulo: "Total", formato: "moneda", decimales: 0 }, { titulo: "Cierre", formato: "fecha" }],
  filas: [
    ["Norte", 12500000, 13200000, null, "2026-01-31"],
    ["Sur", 9800000, 10400000, null, "2026-02-28"],
    ["=cmd|' /C calc'!A0", 7600000, 7100000, null, null],
    ["Total", null, null, null, null],
  ],
  formulas: [
    { celda: "D2", formula: "B2+C2" },
    { celda: "D3", formula: "B3+C3" },
    { celda: "D4", formula: "B4+C4" },
    { celda: "B5", formula: "SUM(B2:B4)" },
    { celda: "C5", formula: "SUM(C2:C4)" },
    { celda: "D5", formula: "SUM(D2:D4)" },
  ],
  totales: true,
  graficas: [{ grafica: "columnas", titulo: "Enero y febrero por región", categorias: "A", series: ["B", "C"], hasta: 4 }],
};

const slides = [
  { titulo: "Resultados del trimestre", puntos: ["Ventas **+12,4 %**", "Norte lidera", "Oriente cae por inventario"], grafica: { grafica: "columnas", titulo: "Ventas por región", categorias: ["Norte", "Sur", "Oriente"], series: [{ nombre: "Marzo", valores: [14.8, 12.1, 6.9] }] } },
  { diseno: "seccion", titulo: "Detalle", subtitulo: "Por región" },
  { titulo: "Tabla de ventas", tabla: { columnas: [{ titulo: "Región" }, { titulo: "Marzo", formato: "decimal" }], filas: [["Norte", 14.8], ["Sur", 12.1]], fuente: "Ejemplo" } },
];

type Format = "docx" | "xlsx" | "pptx" | "pdf" | "csv" | "md";

/** El pedido completo de cada formato (lo que mandaría el asistente a documento_crear). */
export function sample(formato: Format, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const head = { formato, titulo: "Informe de ventas del primer trimestre", subtitulo: "Resultados por región y producto", ...extra };
  if (formato === "xlsx" || formato === "csv") return { ...head, hojas: [sheet] };
  if (formato === "pptx") return { ...head, diapositivas: slides };
  return { ...head, portada: { detalle: ["Para: Dirección comercial", "Periodo: enero a marzo"] }, secciones: sections };
}

export const EXPECTED = { regions, columns, line, pie, bars, areas, table, sheet, slides };
