/**
 * El mismo contenido en otra forma: una hoja de cálculo como documento, un documento como presentación, una presentación como
 * libro. Así cualquier documento sale en cualquier formato sin volver a escribirlo. Nada se pierde: lo que un formato no tiene se
 * reparte (una tabla larga en varias láminas) o va en su forma más cercana (un párrafo, en una hoja de texto).
 */
import { DOC_LIMITS as L, DOC_TEXT, colLetter, plain, type BlockIR, type ColIR, type DocFormat, type DocIR, type Scalar, type SectionIR, type SheetCellIR, type SheetChartIR, type SheetIR, type SlideIR, type TableIR } from "../../shared/documents.js";
import { placeCharts } from "./resolve.js";

type Shape = "secciones" | "hojas" | "diapositivas";
export const shapeOf = (d: Pick<DocIR, Shape>): Shape => (d.hojas.length ? "hojas" : d.diapositivas.length ? "diapositivas" : "secciones");
/** Cómo describe su contenido cada formato (json y xml guardan cualquiera). */
const NEEDS: Partial<Record<DocFormat, Shape>> = { docx: "secciones", pdf: "secciones", md: "secciones", txt: "secciones", html: "secciones", rtf: "secciones", xlsx: "hojas", csv: "hojas", tsv: "hojas", jsonl: "hojas", pptx: "diapositivas", odt: "secciones", ods: "hojas", odp: "diapositivas" };

export function adapt(d: DocIR): DocIR {
  const have = shapeOf(d);
  // Una presentación en PDF o en HTML sigue siendo una presentación: sale lámina por lámina.
  const need = (d.formato === "pdf" || d.formato === "html") && have === "diapositivas" ? "diapositivas" : NEEDS[d.formato];
  if (!need || need === have) return need === "secciones" ? fitPage(d) : d;
  const sections = have === "secciones" ? d.secciones : have === "hojas" ? d.hojas.map(sheetToSection) : slidesToSections(d);
  if (need === "secciones") return fitPage({ ...d, hojas: [], diapositivas: [], secciones: sections });
  if (need === "hojas") return { ...d, secciones: [], diapositivas: [], hojas: sectionsToSheets(sections, d) };
  return { ...d, secciones: [], hojas: [], diapositivas: sectionsToSlides(sections, d) };
}

/** Tablas anchas: la página se acuesta si la persona no dijo otra cosa, y lo que aun así no cabe se reparte por columnas. */
const WIDE = 7;
const MAX_COLS = 14;
function fitPage(doc: DocIR): DocIR {
  // Una figura que se llama como el documento no repite su título justo debajo.
  const d: DocIR = { ...doc, secciones: doc.secciones.map((s) => ({ ...s, bloques: s.bloques.map((b) => ("titulo" in b && b.titulo === doc.titulo && b.tipo !== "tabla" ? { ...b, titulo: undefined } : b)) })) };
  const tables = d.secciones.flatMap((s) => s.bloques.filter((b) => b.tipo === "tabla"));
  const widest = Math.max(0, ...tables.map((t) => t.columnas.length));
  const ir: DocIR = widest > WIDE && !d.orientacionPedida ? { ...d, orientacion: "horizontal" } : d;
  if (widest <= MAX_COLS) return ir;
  return {
    ...ir,
    secciones: ir.secciones.map((s) => ({
      ...s,
      bloques: s.bloques.flatMap((b): BlockIR[] => {
        if (b.tipo !== "tabla" || b.columnas.length <= MAX_COLS) return [b];
        // La primera columna (la que dice de qué es cada fila) se repite en cada parte.
        const out: BlockIR[] = [];
        for (let at = 1; at < b.columnas.length; at += MAX_COLS - 1) {
          const pick = <T>(r: T[]) => [r[0], ...r.slice(at, at + MAX_COLS - 1)];
          out.push({ ...b, titulo: at === 1 ? b.titulo : undefined, columnas: pick(b.columnas), filas: b.filas.map(pick) });
        }
        return out;
      }),
    })),
  };
}

const valueOf = (c: SheetCellIR): Scalar => (c !== null && typeof c === "object" ? c.v : c);

function sheetToSection(s: SheetIR): SectionIR {
  const table: BlockIR = { tipo: "tabla", columnas: s.columnas, filas: s.filas.map((r) => r.map(valueOf)), totales: s.totales };
  return { titulo: s.nombre, bloques: [...(s.filas.length ? [table] : []), ...(s.dibujos ?? []).map(({ ancla: _a, ...d }): BlockIR => d), ...s.graficas.map(({ rango: _r, ancla: _a, aparte: _p, ancho: _w, alto: _h, ...c }): BlockIR => ({ tipo: "grafica", ...c }))] };
}

function slidesToSections(d: DocIR): SectionIR[] {
  return d.diapositivas.flatMap((s): SectionIR[] => {
    // La portada ya es el título del documento; solo se conserva lo que agregue.
    if (s.diseno === "portada") return [];
    const bloques: BlockIR[] = [];
    if (s.subtitulo) bloques.push({ tipo: "parrafo", texto: s.subtitulo, estilo: "normal" });
    if (s.cita) bloques.push({ tipo: "parrafo", texto: `«${s.cita.texto}»${s.cita.autor ? ` — ${s.cita.autor}` : ""}`, estilo: "nota" });
    if (s.cifras) bloques.push({ tipo: "lista", items: s.cifras.map((c) => `**${c.valor}** ${c.texto}${c.nota ? ` (${c.nota})` : ""}`), ordenada: false });
    for (const c of s.columnas ?? []) {
      if (c.titulo) bloques.push({ tipo: "subtitulo", texto: c.titulo });
      if (c.texto) bloques.push({ tipo: "parrafo", texto: c.texto, estilo: "normal" });
      if (c.puntos?.length) bloques.push({ tipo: "lista", items: c.puntos, ordenada: false });
    }
    if (s.puntos.length) bloques.push({ tipo: "lista", items: s.puntos, ordenada: false });
    if (s.tabla) bloques.push({ tipo: "tabla", ...s.tabla });
    if (s.grafica) bloques.push({ tipo: "grafica", ...s.grafica });
    if (s.diagrama) bloques.push({ tipo: "diagrama", ...s.diagrama });
    if (s.imagen) bloques.push({ tipo: "imagen", ...s.imagen });
    if (s.conclusion) bloques.push({ tipo: "parrafo", texto: s.conclusion, estilo: "destacado" });
    return [{ titulo: s.titulo, bloques }];
  });
}

/** Nombres de hoja que Excel acepta, sin repetir. */
export function sheetNamer() {
  const taken = new Set<string>();
  return (raw: string): string => {
    const clean = plain(raw).replace(/[[\]:*?/\\]/g, " ").replace(/\s+/g, " ").replace(/^'+|'+$/g, "").trim() || "Hoja";
    let name = clean.slice(0, L.sheetNameChars).trim();
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${clean.slice(0, L.sheetNameChars - String(i).length - 1).trim()} ${i}`;
    taken.add(name.toLowerCase());
    return name;
  };
}

const textCol = (titulo: string): ColIR => ({ titulo, formato: "texto", decimales: 0, alinear: "izquierda" });

/** Un documento como libro: una hoja con sus textos y una por cada tabla o gráfica. */
function sectionsToSheets(sections: SectionIR[], d: DocIR): SheetIR[] {
  const es = d.idioma === "es";
  const name = sheetNamer();
  const texts: SheetCellIR[][] = [];
  const data: Array<{ title: string; sheet: Omit<SheetIR, "nombre"> }> = [];
  for (const s of sections) {
    for (const b of s.bloques) {
      if (b.tipo === "parrafo" || b.tipo === "subtitulo") texts.push([s.titulo, plain(b.texto)]);
      else if (b.tipo === "lista") b.items.forEach((it, i) => texts.push([s.titulo, b.ordenada ? `${i + 1}. ${plain(it)}` : `• ${plain(it)}`]));
      else if (b.tipo === "tabla") data.push({ title: b.titulo ?? s.titulo, sheet: { columnas: b.columnas, filas: b.filas, totales: b.totales, graficas: [] } });
      else if (b.tipo === "grafica") data.push({ title: b.titulo ?? s.titulo, sheet: chartSheet(b, es) });
      else if (b.tipo === "diagrama" || b.tipo === "imagen") data.push({ title: (b.tipo === "diagrama" ? b.titulo : b.pie) ?? (s.titulo || (es ? "Dibujo" : "Drawing")), sheet: { columnas: [], filas: [], totales: false, graficas: [], dibujos: [{ ...b, ancla: { col: 2, fila: 2 } }] } });
      else if (b.tipo === "firmas") for (const f of b.firmantes) texts.push([es ? "Firma" : "Signature", [f.nombre, f.cargo, f.fecha].filter(Boolean).join(" · ")]);
    }
  }
  // Un documento que es una sola tabla es una sola hoja; si trae texto, va primero con su sección.
  const out: SheetIR[] = [];
  const heads = sections.filter((s) => !s.bloques.length).map((s): SheetCellIR[] => [s.titulo, null]);
  if (texts.length || heads.length || !data.length) out.push({ nombre: name(es ? "Contenido" : "Content"), columnas: [textCol(es ? "Sección" : "Section"), textCol(es ? "Texto" : "Text")], filas: [...texts, ...heads], totales: false, graficas: [] });
  for (const x of data) out.push({ nombre: name(x.title), ...x.sheet });
  return out;
}

/** Una gráfica con sus datos en celdas, para que en Excel quede ligada a ellas. */
export function chartSheet(c: Extract<BlockIR, { tipo: "grafica" }>, es: boolean): Omit<SheetIR, "nombre"> {
  const { tipo: _t, ...chart } = c;
  const scatter = c.grafica === "dispersion";
  const n = Math.max(c.categorias.length, ...c.series.map((s) => s.valores.length));
  const numeric = (titulo: string, eje2?: boolean): ColIR => ({ titulo, ...(eje2 && c.formato2 ? c.formato2 : { formato: c.formato === "texto" ? "decimal" : c.formato, decimales: c.decimales }), alinear: "derecha" });
  const columnas = scatter ? c.series.flatMap((s) => [{ ...textCol(c.ejeX ?? "X"), formato: "decimal", decimales: s.x!.every(Number.isInteger) ? 0 : 2, alinear: "derecha" } satisfies ColIR, numeric(s.nombre)]) : [textCol(c.ejeX ?? (es ? "Categoría" : "Category")), ...c.series.map((s) => numeric(s.nombre, s.eje2))];
  const filas = Array.from({ length: n }, (_, i): SheetCellIR[] => (scatter ? c.series.flatMap((s) => [s.x![i] ?? null, s.valores[i] ?? null]) : [c.categorias[i] ?? null, ...c.series.map((s) => s.valores[i] ?? null)]));
  const at = (i: number) => colLetter(scatter ? i * 2 + 2 : i + 2);
  const g: SheetChartIR = {
    ...chart,
    rango: { categorias: "A", series: c.series.map((_, i) => at(i)), desde: 2, hasta: n + 1, ...(scatter ? { x: c.series.map((_, i) => colLetter(i * 2 + 1)) } : {}) },
    ancla: { col: columnas.length + 2, fila: 2 },
    ...(c.grafica === "cascada" ? { aparte: true } : {}),
  };
  const sheet: SheetIR = { nombre: "", columnas, filas, totales: false, graficas: [g] };
  placeCharts(sheet, () => false);
  const { nombre: _n, ...rest } = sheet;
  return rest;
}

const SLIDE_CHARS = 520;

/** Un documento como presentación: cada sección en sus láminas, con los párrafos como puntos y las tablas repartidas. */
function sectionsToSlides(sections: SectionIR[], d: DocIR): SlideIR[] {
  const out: SlideIR[] = [{ diseno: "portada", titulo: d.titulo, ...(d.subtitulo ? { subtitulo: d.subtitulo } : {}), puntos: [] }];
  const t = DOC_TEXT[d.idioma];
  for (const s of sections) {
    let points: string[] = [];
    let title = s.titulo;
    const flush = () => {
      while (points.length) {
        let n = 0;
        let chars = 0;
        while (n < points.length && n < 7 && (n === 0 || chars + points[n].length <= SLIDE_CHARS)) chars += points[n++].length;
        out.push({ diseno: "contenido", titulo: title, puntos: points.slice(0, n) });
        points = points.slice(n);
      }
    };
    if (!s.bloques.length) out.push({ diseno: "seccion", titulo: s.titulo, puntos: [] });
    for (const b of s.bloques) {
      if (b.tipo === "parrafo") points.push(...sentences(b.texto));
      else if (b.tipo === "lista") points.push(...b.items.flatMap(sentences));
      else if (b.tipo === "subtitulo") {
        flush();
        title = b.texto;
      } else if (b.tipo === "tabla") {
        flush();
        out.push(...tableSlides(b, b.titulo ?? title, t.table));
      } else if (b.tipo === "grafica") {
        flush();
        const { tipo: _t, ...g } = b;
        out.push({ diseno: "contenido", titulo: b.titulo ?? title, puntos: [], grafica: g });
      } else if (b.tipo === "diagrama") {
        flush();
        const { tipo: _t, ancho: _w, alto: _h, ...g } = b;
        out.push({ diseno: "contenido", titulo: b.titulo ?? title, puntos: [], diagrama: g });
      } else if (b.tipo === "imagen") {
        // La imagen acompaña a lo que se venía diciendo; si hay mucho texto, va en su propia lámina.
        const { tipo: _t, ancho: _w, alto: _h, ...g } = b;
        const near = points.length > 0 && points.length <= 5 && points.join("").length < 320;
        if (!near) flush();
        out.push({ diseno: "contenido", titulo: title, puntos: near ? points : [], imagen: g });
        if (near) points = [];
      } else if (b.tipo === "firmas") points.push(...b.firmantes.map((f) => [f.nombre, f.cargo].filter(Boolean).join(", ")).filter(Boolean));
    }
    flush();
  }
  return out;
}

/** Un párrafo largo se parte por frases: un punto de una lámina se lee de una mirada. */
function sentences(text: string): string[] {
  if (text.length <= 260) return [text];
  const out: string[] = [];
  let now = "";
  for (const s of text.split(/(?<=[.!?])\s+/)) {
    if (now && now.length + s.length > 240) {
      out.push(now);
      now = s;
    } else now = now ? `${now} ${s}` : s;
  }
  if (now) out.push(now);
  return out;
}

function tableSlides(t: TableIR, titulo: string, _label: string): SlideIR[] {
  const rows = 12;
  const out: SlideIR[] = [];
  const cols = L.slideTableCols;
  for (let c = 0; c === 0 || c < t.columnas.length - 1; c += cols - 1) {
    const pick = <T>(r: T[]) => (c === 0 ? r.slice(0, cols) : [r[0], ...r.slice(c + 1, c + cols)]);
    if (c > 0 && pick(t.columnas).length < 2) break;
    for (let i = 0; i === 0 || i < t.filas.length; i += rows) {
      const last = i + rows >= t.filas.length;
      out.push({ diseno: "contenido", titulo, puntos: [], tabla: { columnas: pick(t.columnas), filas: t.filas.slice(i, i + rows).map(pick), totales: t.totales && last, ...(t.fuente && last ? { fuente: t.fuente } : {}) } });
    }
  }
  return out;
}
