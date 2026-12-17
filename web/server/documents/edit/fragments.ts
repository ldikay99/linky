/**
 * Lo nuevo que entra en un archivo de la persona (una tabla, una gráfica, un diagrama, una imagen, su firma, una lámina) se arma con los
 * mismos generadores de los documentos de Linky, con los colores, la letra y el ancho del archivo, y sale listo para coserlo.
 */
import { parseColor } from "../../../shared/colors.js";
import { colLetter, type ChartIR, type DocIR, type SheetIR } from "../../../shared/documents.js";
import { layoutBody } from "../../../shared/slides.js";
import { expected } from "../../errors.js";
import { parseSpec } from "../build.js";
import { absRange, chartXml, type ChartRefs } from "../chartXml.js";
import { chartWorkbook, dataColumns, drawingXml } from "../excel.js";
import { assetKey, loadAssets, prepareImage, type Assets, type ReadImage } from "../images/index.js";
import { CT, NS, REL, numFmtCode, type Files, type Rel } from "../ooxml.js";
import { slidePiece } from "../powerpoint.js";
import { SpecError, resolveDoc } from "../resolve.js";
import { wordPiece } from "../word.js";
import type { ChartInfo } from "./charts.js";
import type { Change, Fragment } from "./common.js";
import type { Info, OfficeKind } from "./worker.js";

type Values = Record<string, unknown>;
const VISUAL = new Set(["tabla", "grafica", "diagrama", "imagen", "firmas", "firma"]);
/** Los campos que un cambio de gráfica puede hacer sin rehacerla. */
const IN_PLACE = new Set(["titulo", "ancho", "alto", "x", "y", "celda"]);
const CHART_REF = /(^|\.)(g\d+|grafica)$/i;
const IMAGE_REF = /(^|\.)(i\d+|imagen)$/i;

export const isVisual = (v: Values) => VISUAL.has(String(v.tipo ?? "")) || typeof v.grafica === "string" || Array.isArray(v.nodos) || typeof v.firma === "string" || (typeof v.archivo === "string" && !v.tipo) || (Array.isArray(v.columnas) && Array.isArray(v.filas) && v.nombre === undefined && v.titulo === undefined);
const isSlide = (c: Change) => c.accion === "agregar" && !c.valores?.tipo && typeof c.valores?.titulo === "string" && !c.valores.nombre;
/** Si hace falta abrir el archivo antes para conocer su letra, sus colores, sus medidas o sus datos. */
export const needsInfo = (kind: OfficeKind, changes: Change[]) =>
  changes.some((c) => (c.accion === "agregar" && (isVisual(c.valores ?? {}) || (kind === "pptx" && isSlide(c)))) || (c.accion === "poner" && CHART_REF.test(c.en ?? "") && Object.keys(c.valores ?? {}).some((k) => !IN_PLACE.has(k))));

/** Colores por nombre o código, y el formato de número, como los guarda Office. */
export function normalizeLook(c: Change): Change {
  const v = c.valores;
  if (c.accion !== "poner" || !v || CHART_REF.test(c.en ?? "")) return c;
  const out: Values = { ...v };
  for (const k of ["color", "fondo"]) {
    if (typeof v[k] !== "string") continue;
    const rgb = parseColor(v[k]);
    if (!rgb) throw expected(`No conozco el color «${v[k]}»: usa su nombre o su código, por ejemplo #1F5FA8.`, 422);
    out[k] = rgb;
    out[`${k}Dicho`] = v[k];
  }
  if (typeof v.formato === "string") {
    const f = ["entero", "decimal", "moneda", "porcentaje", "fecha", "texto"].find((x) => x === v.formato);
    if (!f) throw expected("El formato de unas celdas es entero, decimal, moneda, porcentaje, fecha o texto.", 422);
    out.codigo = f === "texto" ? "@" : numFmtCode(f as "decimal", typeof v.decimales === "number" ? v.decimales : f === "decimal" ? 2 : f === "porcentaje" ? 1 : 0, "es");
  }
  return { ...c, valores: out };
}

export type Source = { info: Info; kind: OfficeKind; author: string; today: string; image: ReadImage; /** El archivo como queda antes de este cambio, y la pieza nombrada como se llama ahí. */ before: (ref: string) => Promise<Info & { at: string }>; notes: string[] };

/** El contenido resuelto con el aspecto del archivo. */
async function resolved(spec: Values, s: Source): Promise<{ ir: DocIR; assets: Assets }> {
  // Los textos de un diagrama se miden para su caja: con una letra más ancha que la medida se saldrían.
  const drawn = JSON.stringify(spec).includes('"nodos":');
  const { look } = s.info;
  const colors = look.accents.length > 1 ? { colorPrincipal: `#${look.accents[0]}`, colores: look.accents.map((c) => `#${c}`) } : {};
  const doc = parseSpec({ titulo: "Documento", autoria: false, ...colors, ...spec });
  const assets = await loadAssets(doc, s.image);
  try {
    const ir = resolveDoc(doc, { author: s.author, today: s.today, sizes: assets });
    return { ir: { ...ir, tema: { ...ir.tema, ...(look.font && !drawn ? { font: look.font } : {}) } }, assets };
  } catch (e) {
    if (e instanceof SpecError) throw expected(e.message, 422);
    throw e;
  }
}

/** Las partes de un generador como las espera el hilo: cada gráfica con su libro, cada imagen con su tipo. */
function pack(files: Files, rels: Rel[], host: "word" | "ppt" | "xl"): Pick<Fragment, "parts" | "rels"> {
  const parts: Fragment["parts"] = [];
  const out: Fragment["rels"] = [];
  const bytes = (x: Uint8Array | string) => (typeof x === "string" ? Buffer.from(x, "utf8") : x);
  for (const [name, data] of Object.entries(files)) {
    const own = /^(.*)\/_rels\/(.+)\.rels$/.exec(name);
    if (own) {
      const from = `${own[1]}/${own[2]}`;
      for (const m of String(data).matchAll(/<Relationship Id="([^"]+)" Type="([^"]+)" Target="([^"]+)"/g)) out.push({ id: m[1], type: m[2], target: new URL(m[3], `http://x/${from}`).pathname.slice(1), from });
    } else if (name.includes("/charts/")) parts.push({ name, bytes: bytes(data), type: CT.chart, override: true });
    else if (name.endsWith(".xlsx")) parts.push({ name, bytes: bytes(data), type: CT.embeddedXlsx });
    else parts.push({ name, bytes: bytes(data), type: name.endsWith(".png") ? "image/png" : "image/jpeg" });
  }
  const abs = (r: Rel) => (r.external ? r.target : new URL(r.target, `http://x/${host === "word" ? "word/document.xml" : host === "ppt" ? "ppt/slides/slide.xml" : "xl/drawings/drawing.xml"}`).pathname.slice(1));
  return { parts, rels: [...rels.map((r) => ({ id: r.id, type: r.type, target: abs(r), ...(r.external ? { external: true } : {}) })), ...out] };
}

const NAMES: Record<string, string> = { tabla: "Tabla", grafica: "Gráfica", diagrama: "Diagrama", imagen: "Imagen", firmas: "Firmas", firma: "Firma" };
const said = (kind: string, title?: unknown) => `${NAMES[kind]}${typeof title === "string" && title ? ` «${title.slice(0, 40)}»` : ""}: se agregó`;
const kindOf = (v: Values) => (VISUAL.has(String(v.tipo)) ? String(v.tipo) : typeof v.grafica === "string" ? "grafica" : v.nodos ? "diagrama" : typeof v.firma === "string" ? "firma" : typeof v.archivo === "string" ? "imagen" : "tabla");

/** La firma sola es una imagen con el fondo transparente, del tamaño de una firma. */
async function ink(v: Values, s: Source): Promise<{ ir: DocIR; assets: Assets }> {
  const id = String(v.firma ?? v.archivo ?? "");
  const f = await s.image(id);
  if (!f) throw expected(`No está el adjunto ${id}: usa el id de la firma que subió o dibujó la persona.`, 422);
  const asset = await prepareImage(f.bytes, f.name, true);
  const assets: Assets = new Map([[assetKey(id), asset]]);
  const width = typeof v.ancho === "number" ? v.ancho : Math.min(5, (2 * asset.width) / asset.height);
  const image = { archivo: id, px: { w: asset.width, h: asset.height }, ancho: width, alt: "Firma", alinear: (typeof v.alinear === "string" ? v.alinear : "izquierda") as "izquierda" };
  const { ir } = await resolved({ formato: "docx", secciones: [{ titulo: "", bloques: [{ tipo: "parrafo", texto: "x" }] }] }, s);
  ir.secciones = [{ titulo: "", bloques: [{ tipo: "imagen", ...image }] }];
  ir.diapositivas = [{ diseno: "contenido", titulo: "x", puntos: [], imagen: image }];
  ir.hojas = [{ nombre: "x", columnas: [], filas: [], totales: false, graficas: [], dibujos: [{ tipo: "imagen", ...image, ancla: { col: 1, fila: 1 } }] }];
  return { ir, assets };
}

async function forWord(v: Values, s: Source): Promise<Fragment> {
  const kind = kindOf(v);
  const { ir, assets } = kind === "firma" ? await ink(v, s) : await resolved({ formato: "docx", secciones: [{ titulo: "", bloques: [{ ...v, tipo: kind }] }] }, s);
  const p = await wordPiece(ir, s.info.width ?? 468, assets);
  return { body: p.body, said: said(kind, v.titulo), ns: { wp: "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing", a: NS.a, r: NS.r, pic: NS.pic, c: NS.c, wps: "http://schemas.microsoft.com/office/word/2010/wordprocessingShape", wpg: "http://schemas.microsoft.com/office/word/2010/wordprocessingGroup", mc: "http://schemas.openxmlformats.org/markup-compatibility/2006" }, styles: p.styles, ...pack(p.files, p.rels, "word") };
}

/** El recuadro libre más grande de una lámina: entero, mitades o cuartos del lugar del contenido. */
function freeBox(s: Source, ref: string, v: Values) {
  const deck = s.info.deck!;
  const slide = deck.slides.find((x) => x.ref === ref.split(".")[0].toLowerCase());
  const f = slide?.frame ?? deck.frame;
  const cm = (k: string) => (typeof v[k] === "number" ? (v[k] as number) * 28.3465 : undefined);
  if (cm("x") !== undefined || cm("y") !== undefined) return { x: cm("x") ?? f.x, y: cm("y") ?? f.y, w: cm("ancho") ?? f.w / 2, h: cm("alto") ?? f.h / 2 };
  const half = { w: f.w / 2 - 8, h: f.h / 2 - 8 };
  const right = { x: f.x + f.w - half.w, y: f.y, w: half.w, h: f.h };
  const left = { x: f.x, y: f.y, w: half.w, h: f.h };
  const low = { x: f.x, y: f.y + f.h - half.h, w: f.w, h: half.h };
  const wanted = { derecha: right, izquierda: left }[String(v.alinear ?? "")];
  const boxes = [...(wanted ? [wanted] : []), { ...f }, right, left, low, { x: f.x, y: f.y, w: f.w, h: half.h }, { ...right, y: low.y, h: half.h }, { ...left, y: low.y, h: half.h }, { ...right, h: half.h }];
  const free = (b: typeof f) => !(slide?.used ?? []).some((u) => u.x + 6 < b.x + b.w && b.x + 6 < u.x + u.w && u.y + 6 < b.y + b.h && b.y + 6 < u.y + u.h);
  const hit = boxes.find(free);
  if (!hit) throw expected(`En ${ref} no queda espacio: di dónde con x, y, ancho y alto en cm, quita algo antes o ponlo en una lámina nueva.`, 422);
  return hit;
}

async function forDeck(c: Change, s: Source): Promise<Fragment> {
  const v = c.valores ?? {};
  if (isSlide(c)) {
    const { ir, assets } = await resolved({ formato: "pptx", diapositivas: [v] }, s);
    const slide = ir.diapositivas.at(-1)!;
    const cover = slide.diseno === "portada" || slide.diseno === "seccion" || slide.diseno === "cierre";
    const visual = slide.tabla ?? slide.grafica ?? slide.diagrama ?? slide.imagen ?? slide.columnas ?? slide.cifras ?? slide.cita ?? slide.conclusion;
    const lines = cover ? [...(slide.subtitulo ? [slide.subtitulo] : []), ...slide.puntos] : visual ? [] : slide.puntos;
    const base: Fragment = { body: "", said: "", ns: {}, rels: [], parts: [], slide: { layout: cover ? slide.diseno : lines.length ? "texto" : "titulo", titulo: slide.titulo, lines: lines.map(bare), ...(slide.notas ? { notas: slide.notas } : {}) } };
    if (cover || !visual) return base;
    const laid = layoutBody(slide, ir, s.info.deck!.frame);
    s.notes.push(...laid.issues.map((x) => `Lámina «${slide.titulo}»: ${x}.`));
    const p = await slidePiece(laid.els, ir, assets);
    return { ...base, body: p.body, ...pack(p.files, p.rels, "ppt") };
  }
  const kind = kindOf(v);
  if (kind === "firmas") throw expected("En una lámina se pone la firma (tipo «firma»); el bloque con varios firmantes va en un Word o un PDF.", 422);
  const ref = c.en ?? c.a ?? "";
  if (!/^d\d+/i.test(ref)) throw expected("Di en qué lámina va («en»: «d3»).", 422);
  const { tipo: _t, x: _x, y: _y, ...own } = v;
  const { ir, assets } = kind === "firma" ? await ink(v, s) : await resolved({ formato: "pptx", diapositivas: [{ titulo: "x", [kind]: own }] }, s);
  const laid = layoutBody(ir.diapositivas.at(-1)!, ir, freeBox(s, ref, v));
  s.notes.push(...laid.issues.map((x) => `${ref}: ${x}.`));
  const p = await slidePiece(laid.els, ir, assets);
  return { body: p.body, said: said(kind, v.titulo).toLowerCase().replace(": se agregó", "").replace(/^/, "se agregó: "), ns: {}, ...pack(p.files, p.rels, "ppt") };
}
const bare = (t: string) => t.replace(/\*\*([^*]+)\*\*|\*([^*]+)\*/g, "$1$2").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");

async function forSheet(c: Change, s: Source): Promise<Fragment> {
  const v = c.valores ?? {};
  const kind = kindOf(v);
  if (kind === "tabla" || kind === "firmas") throw expected("En un Excel una tabla son filas y columnas: agrégalas a una hoja o crea una hoja nueva con «nombre», «columnas» y «filas».", 422);
  const { tipo: _t, celda: _c, hoja, ubicacion, ...own } = v;
  if (typeof ubicacion === "string" && !v.celda) v.celda = ubicacion;
  let ir: DocIR;
  let assets: Assets = new Map();
  const files: Files = {};
  let helper: Fragment["helper"];
  if (kind === "grafica") {
    const data = (await s.before(typeof hoja === "string" ? hoja : (c.en ?? c.a ?? ""))).sheet!;
    const taken = new Set(data.names.map((n) => n.toLowerCase()));
    let extra = "Datos de gráficas";
    for (let i = 2; taken.has(extra.toLowerCase()); i++) extra = `Datos de gráficas ${i}`;
    let refs: ChartRefs;
    if (Array.isArray(v.categorias)) {
      ({ ir } = await resolved({ formato: "docx", secciones: [{ titulo: "", bloques: [{ ...own, tipo: "grafica" }] }] }, s));
      const chart = ir.secciones[0].bloques[0] as unknown as ChartIR;
      const d = dataColumns(chart, "es");
      helper = { name: extra, columns: d.columnas.map((x) => x.titulo), rows: d.filas.map((r) => r.map((x) => (x !== null && typeof x === "object" ? x.v : x))) };
      refs = d.refs(extra, 0);
      ir.hojas = [{ nombre: data.name, columnas: [], filas: [], totales: false, graficas: [{ ...chart, rango: { categorias: "A", series: ["B"], desde: 2, hasta: 2 }, ancla: { col: 1, fila: 1 } }] }];
    } else {
      const letter = (raw: unknown) => {
        const t = String(raw ?? "").trim();
        const i = data.columns.findIndex((x) => x.trim().toLowerCase() === t.toLowerCase() && t);
        return i >= 0 ? colLetter(i + 1) : t.toUpperCase();
      };
      const off = data.header - 1;
      const row = (k: string) => (typeof v[k] === "number" ? { [k]: (v[k] as number) - off } : {});
      const list = (k: string) => (Array.isArray(v[k]) ? { [k]: (v[k] as unknown[]).map(letter) } : {});
      const sheet = {
        nombre: data.name.replace(/[[\]:*?/\\]/g, " "),
        columnas: data.columns.map((x, i) => ({ titulo: x.slice(0, 80) || `Columna ${colLetter(i + 1)}` })),
        filas: data.rows.map((r) => r.map((x) => (typeof x === "boolean" ? (x ? "Sí" : "No") : x))),
        totales: data.total !== null,
        graficas: [{ ...own, categorias: letter(v.categorias), series: (Array.isArray(v.series) ? v.series : [v.series]).map(letter), ...list("lineas"), ...list("segundoEje"), ...row("desde"), ...row("hasta") }],
      };
      ({ ir } = await resolved({ formato: "xlsx", hojas: [sheet] }, s));
      const g = ir.hojas[0].graficas[0];
      if (g.aparte) {
        const d = dataColumns(g, "es");
        helper = { name: extra, columns: d.columnas.map((x) => x.titulo), rows: d.filas.map((r) => r.map((x) => (x !== null && typeof x === "object" ? x.v : x))) };
        refs = d.refs(extra, 0);
      } else {
        const r = g.rango;
        const at = (l: string) => absRange(data.name, l, r.desde + off, r.hasta + off);
        refs = { cats: at(r.categorias), series: r.series.map((l, i) => ({ name: absRange(data.name, l, data.header, data.header), values: at(l), ...(g.grafica === "dispersion" ? { x: at(r.x?.[i] ?? r.categorias) } : {}) })) };
      }
    }
    files["xl/charts/chart1.xml"] = chartXml(ir.hojas[0].graficas[0], refs, { lang: "es", theme: ir.tema, showTitle: true });
  } else if (kind === "firma") ({ ir, assets } = await ink(v, s));
  else {
    const block = { ...own, tipo: kind };
    ({ ir, assets } = await resolved({ formato: "docx", secciones: [{ titulo: "", bloques: [block] }] }, s));
    ir.hojas = [{ nombre: "x", columnas: [], filas: [], totales: false, graficas: [], dibujos: [{ ...(ir.secciones[0].bloques[0] as object), ancla: { col: 1, fila: 1 } } as NonNullable<SheetIR["dibujos"]>[number]] }];
  }
  const rels: Rel[] = kind === "grafica" ? [{ id: "rId1", type: REL.chart, target: "../charts/chart1.xml" }] : [];
  const sheet = ir.hojas[0];
  const xml = drawingXml(sheet, {
    lang: "es",
    theme: ir.tema,
    assets,
    rid: (file) => {
      const a = assets.get(assetKey(file))!;
      files[`xl/media/image1.${a.type}`] = a.bytes;
      if (!rels.length) rels.push({ id: "rId1", type: REL.image, target: `../media/image1.${a.type}` });
      return "rId1";
    },
  });
  const body = /<xdr:wsDr[^>]*>([\s\S]*)<\/xdr:wsDr>/.exec(xml)![1].replace(/<xdr:from><xdr:col>\d+<\/xdr:col>(.*?)<xdr:row>\d+<\/xdr:row>/, "<xdr:from><xdr:col>__COL__</xdr:col>$1<xdr:row>__ROW__</xdr:row>");
  return { body, said: said(kind, v.titulo), ns: {}, ...(helper ? { helper } : {}), ...pack(files, rels, "xl") };
}

/** Una gráfica que ya está, con otro tipo, otros colores u otras etiquetas, y los mismos datos. */
async function redo(c: Change, s: Source): Promise<Fragment | null> {
  const v = c.valores ?? {};
  if (!Object.keys(v).some((k) => !IN_PLACE.has(k))) return null;
  const now = await s.before((c.en ?? "").replace(/grafica$/i, "g1"));
  const g: (ChartInfo & { ref: string }) | undefined = now.charts.find((x) => x.ref === now.at.toLowerCase());
  if (!g) throw expected(`No existe la gráfica «${c.en}»: ${now.charts.length ? `están ${now.charts.map((x) => x.ref).join(", ")}` : "el archivo no tiene gráficas"}.`, 422);
  // Otras columnas de la misma hoja: se arma como una nueva, en el lugar de la que está.
  if (s.kind === "xlsx" && (typeof v.categorias === "string" || (Array.isArray(v.series) && v.series.every((x) => typeof x === "string")))) {
    const col = (r: string) => /!\$?([A-Z]{1,3})\$/.exec(r)?.[1];
    const sheet = g.refs.cats ? { hoja: g.refs.cats.replace(/!.*$/, "").replace(/^'|'$/g, "").replace(/''/g, "'") } : {};
    const { ancho: _w, alto: _h, celda: _p, ...own } = v;
    const f = await forSheet({ ...c, valores: { tipo: "grafica", grafica: g.tipo, ...(g.titulo ? { titulo: g.titulo } : {}), ...sheet, categorias: col(g.refs.cats), series: g.refs.series.map((x) => col(x.values)), ...own } }, s);
    if (f.helper) throw expected("En un Excel la gráfica sigue el orden de la hoja: ordena las filas, o agrega una gráfica nueva.", 422);
    return { ...f, body: Buffer.from(f.parts[0].bytes).toString("utf8"), parts: [], rels: [], said: `ahora muestra ${(Array.isArray(v.series) ? v.series : g.series.map((x) => x.nombre)).join(", ")}${typeof v.grafica === "string" ? `, en ${v.grafica}` : ""}` };
  }
  if (!g.series.length) throw expected("Esa gráfica no guardó sus datos: ábrela y guárdala en Office, o quítala y agrega otra.", 422);
  const { ancho: _a, alto: _b, x: _x, y: _y, celda: _c, ...look } = v;
  const n = Math.max(g.categorias.length, ...g.series.map((x) => x.valores.length));
  const kind = String(look.grafica ?? (g.tipo === "combinada" ? "columnas" : g.tipo));
  const own = {
    tipo: "grafica",
    ...(g.titulo ? { titulo: g.titulo.slice(0, 160) } : {}),
    categorias: Array.from({ length: n }, (_, i) => g.categorias[i] || String(i + 1)),
    series: g.series.map((x, i) => ({ nombre: x.nombre || `Serie ${i + 1}`, valores: Array.from({ length: n }, (_, k) => x.valores[k] ?? null), ...(kind === "dispersion" && x.x ? { x: Array.from({ length: n }, (_, k) => x.x![k] ?? 0) } : {}) })),
    ...(["columnas", "barras", "areas"].includes(kind) && g.apilada ? { apilada: true } : {}),
    ...(["columnas", "barras", "areas"].includes(kind) && g.porcentual ? { porcentual: true } : {}),
    ...(g.etiquetas ? { etiquetas: true } : {}),
    ...(g.ejeX && !["torta", "dona"].includes(kind) ? { ejeX: g.ejeX } : {}),
    ...(g.ejeY && !["torta", "dona"].includes(kind) ? { ejeY: g.ejeY } : {}),
    ...look,
    grafica: kind,
  };
  const { ir } = await resolved({ formato: "docx", secciones: [{ titulo: "", bloques: [own] }] }, s);
  const chart = ir.secciones[0].bloques[0] as unknown as ChartIR;
  const moved = kind === "cascada" || kind === "histograma" || (look.orden !== undefined && look.orden !== "original") || look.series !== undefined || look.categorias !== undefined;
  if (moved && s.kind === "xlsx") throw expected("En un Excel la gráfica sigue el orden y los datos de la hoja: ordena o cambia las filas, o agrega una gráfica nueva.", 422);
  let refs: ChartRefs = { cats: g.refs.cats, series: g.refs.series };
  let workbook: Uint8Array | undefined;
  if (moved || !g.refs.cats || g.refs.series.some((x) => !x.values)) {
    const wb = chartWorkbook(chart, { lang: "es", author: s.author, created: new Date(), theme: ir.tema });
    refs = wb.refs;
    workbook = wb.bytes;
  }
  const changed = Object.keys(look).map((k) => (k === "grafica" ? `ahora es ${kind}` : k === "titulo" ? `título «${String(look.titulo).slice(0, 40)}»` : { colores: "colores", paleta: "colores", etiquetas: "etiquetas", leyenda: "leyenda", orden: "orden" }[k] ?? k));
  return { body: chartXml(chart, refs, { lang: "es", theme: ir.tema, showTitle: Boolean(chart.titulo), external: "rId1", ...(s.kind === "pptx" ? { scale: 1.4 } : {}) }), said: [...new Set(changed)].join(", "), ns: {}, rels: [], parts: [], ...(workbook ? { workbook } : {}) };
}

/** Lo que hay que armar para un cambio. null: no trae nada nuevo. */
export async function fragmentFor(c: Change, s: Source): Promise<Fragment | null> {
  const v = c.valores ?? {};
  if (c.accion === "poner") {
    if (CHART_REF.test(c.en ?? "")) return redo(c, s);
    const id = v.archivo ?? v.firma;
    if (IMAGE_REF.test(c.en ?? "") && typeof id === "string") {
      const f = await s.image(id);
      if (!f) throw expected(`No está el adjunto ${id}: usa el id de una imagen de esta conversación.`, 422);
      const a = await prepareImage(f.bytes, f.name, typeof v.firma === "string");
      return { body: "", said: "", ns: {}, rels: [], parts: [], image: { bytes: a.bytes, type: a.type, width: a.width, height: a.height, name: f.name } };
    }
    return null;
  }
  if (c.accion !== "agregar") return null;
  if (s.kind === "pptx" && isSlide(c)) return forDeck(c, s);
  if (!isVisual(v)) return null;
  return s.kind === "docx" ? forWord(v, s) : s.kind === "xlsx" ? forSheet(c, s) : forDeck(c, s);
}
