/**
 * Del pedido al archivo: valida, resuelve el contenido, lo pasa a la forma del formato pedido y lo arma. Devuelve los bytes y las
 * medidas reales (páginas, hojas o láminas) para que nadie diga un número distinto. Si la persona pidió un máximo de páginas, la
 * letra y los espacios se encogen hasta donde se siga leyendo bien.
 */
import { DARK_FORMATS, DOC_LIMITS, FORMAT_LABEL, type DocFormat, type DocIR } from "../../shared/documents.js";
import { expected } from "../errors.js";
import { diagramLetter, fitDiagram } from "../../shared/diagram/index.js";
import { slideIssues } from "../../shared/slides.js";
import { adapt } from "./adapt.js";
import { figureRoom, pageOf } from "./layout.js";
import { buildCsv } from "./csv.js";
import { buildXlsx } from "./excel.js";
import { buildMarkdown } from "./markdown.js";
import { breathe } from "./ooxml.js";
import { wordPages } from "./pages.js";
import { buildDeckPdf, buildPdf } from "./pdf.js";
import { buildHtmlDeck } from "./web/deck.js";
import { buildOdp } from "./odf/deck.js";
import { buildOds } from "./odf/sheet.js";
import { buildOdt } from "./odf/text.js";
import { buildHtml, buildJson, buildJsonl, buildRtf, buildTxt, buildXml } from "./plain.js";
import { buildPptx } from "./powerpoint.js";
import { SpecError, resolveDoc, type Sizes } from "./resolve.js";
import { figurePng, figureSvg, figuresOf } from "./figures.js";
import { convertImage, loadAssets, type Assets, type ReadImage } from "./images/index.js";
import { parseLenient, relaxInput } from "./lenient.js";
import { describeIssues, docSpec, type DocSpec } from "./spec.js";
import { buildDocx } from "./word.js";

/** Cuánto ocupa el documento: páginas, láminas u hojas. */
export type Measure = { unidad: "página" | "diapositiva" | "hoja"; n: number };
export type BuiltFile = { bytes: Buffer; /** Parte de un documento que sale en varios archivos (las hojas de un libro, en CSV). */ part?: string };
export type Built = { /** Tamaño de cada imagen usada. */ sizes: Record<string, { width: number; height: number }>; bytes: Buffer; files: BuiltFile[]; ir: DocIR; format: DocFormat; measure: Measure | null; spec: DocSpec; notes: string[] };

/** Armados a la vez: lo pesado hace fila en vez de apilarse y frenar al servidor. */
function createGate(max: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async function run<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= max) await new Promise<void>((r) => waiting.push(r));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}
const gate = createGate(DOC_LIMITS.concurrent);

const TZ = () => process.env.LINKY_TZ || "America/Bogota";
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ() }).format(new Date());

/**
 * El pedido ya validado o un error esperado con la frase que el asistente corrige. Antes entiende los sinónimos y quita los campos
 * sobrantes inofensivos (lenient.ts); lo que hizo queda en `notes` para que el asistente lo sepa.
 */
export function parseSpec(input: unknown, notes?: string[]): DocSpec {
  const relaxed = relaxInput(input);
  const parsed = parseLenient(docSpec, relaxed.value);
  if (!parsed.success) throw expected(describeIssues(parsed.error), 422);
  notes?.push(...relaxed.notes, ...parsed.notes);
  return parsed.data;
}

/** El contenido final en la forma de su formato: lo que se arma y lo que se muestra. */
export function contentOf(spec: DocSpec, who: { author: string; today: string; sizes?: Sizes }): DocIR {
  return adapt(resolveDoc(spec, who));
}

/** Las hojas con datos: una solo con dibujos no tiene nada que guardar como tabla. */
const tables = (d: DocIR) => d.hojas.filter((h) => h.columnas.length);

/** ¿Lleva gráficas o diagramas? */
const drawn = (d: DocIR) => d.secciones.some((s) => s.bloques.some((b) => b.tipo === "grafica" || b.tipo === "diagrama")) || d.hojas.some((h) => h.graficas.length || h.dibujos?.some((x) => x.tipo === "diagrama")) || d.diapositivas.some((s) => s.grafica || s.diagrama);

/** Lo que no quedó bien y conviene arreglar antes de entregarlo: textos que no caben, tablas largas, diagramas que no se leen. */
function review(d: DocIR, format: DocFormat): string[] {
  if (d.diapositivas.length && (format === "pptx" || format === "odp" || format === "pdf")) return slideIssues(d);
  // En HTML la letra se acomoda a cada pantalla y lo que no cabe se desplaza: no hay nada que recortar.
  if (format !== "docx" && format !== "pdf") return [];
  return d.secciones.flatMap((s) =>
    s.bloques.flatMap((b) => {
      if (b.tipo !== "diagrama") return [];
      const pt = diagramLetter(fitDiagram(b, figureRoom(pageOf(d)), { theme: d.tema, lang: d.idioma, grow: 2 }));
      return pt < 6.5 ? [`El diagrama de ${b.titulo ? `«${b.titulo}»` : `la sección «${s.titulo || d.titulo}»`} queda con la letra muy chica (${Math.round(pt)} pt): conviene dividirlo, cambiar su dirección o poner la página horizontal.`] : [];
    }),
  );
}

/** De la letra normal a la más chica que se sigue leyendo bien. */
const SCALES = [1, 0.95, 0.9, 0.86, 0.82, 0.78];

/** Valida, resuelve y arma el archivo. Lanza un error esperado (con la frase para corregir) si el contenido no sirve. */
export async function buildDocument(input: unknown, who: { author: string; today?: string; image?: ReadImage }): Promise<Built> {
  const relaxed: string[] = [];
  const spec = parseSpec(input, relaxed);
  if (spec.tema && spec.tema !== "claro" && !DARK_FORMATS.has(spec.formato)) relaxed.push(`El tema «${spec.tema}» (fondo oscuro) se ve en PDF y en página web; en ${FORMAT_LABEL[spec.formato]} el papel queda blanco y el tema solo aviva los colores. Díselo a la persona si lo pidió.`);
  if (spec.hojas?.some((h) => h.estilos?.length) && spec.formato !== "xlsx" && spec.formato !== "ods") relaxed.push(`Los colores de las celdas quedan en Excel y OpenDocument; en ${FORMAT_LABEL[spec.formato]} la tabla sale sin ellos. Díselo a la persona.`);
  const assets: Assets = await loadAssets(spec, who.image);
  return gate(async () => {
    const deadline = Date.now() + DOC_LIMITS.buildMs;
    let ir: DocIR;
    try {
      ir = contentOf(spec, { author: who.author, today: who.today ?? today(), sizes: assets });
    } catch (e) {
      if (e instanceof SpecError) throw expected(e.message, 422);
      throw e;
    }
    await breathe();
    const created = new Date();
    const payload = { v: 1, autor: who.author, fecha: ir.fecha, spec };
    const notes: string[] = [...relaxed];
    let files: BuiltFile[] = [];
    let measure: Measure | null = null;
    const pages = (n: number): Measure => ({ unidad: "página", n });
    const missed = (n: number) => {
      if (ir.paginasMax && n > ir.paginasMax) notes.push(`No cupo en ${ir.paginasMax} ${ir.paginasMax === 1 ? "página" : "páginas"} sin que la letra quedara demasiado chica: quedó en ${n}. Para lograrlo hay que quitar o resumir contenido.`);
    };
    try {
      switch (spec.formato) {
        case "docx": {
          const scales = ir.paginasMax ? SCALES : [1];
          const scale = scales.find((k) => wordPages(ir, k) <= (ir.paginasMax ?? Infinity)) ?? scales.at(-1)!;
          const n = wordPages(ir, scale);
          missed(n);
          files = [{ bytes: await buildDocx(ir, payload, created, { scale, pages: n, assets }) }];
          measure = pages(n);
          break;
        }
        case "pdf": {
          if (ir.diapositivas.length) {
            files = [{ bytes: await buildDeckPdf(ir, created, deadline, assets) }];
            measure = { unidad: "diapositiva", n: ir.diapositivas.length };
            break;
          }
          let out = await buildPdf(ir, created, deadline, 1, assets);
          for (const k of SCALES.slice(1)) {
            if (!ir.paginasMax || out.pages <= ir.paginasMax) break;
            out = await buildPdf(ir, created, deadline, k, assets);
          }
          missed(out.pages);
          files = [{ bytes: out.bytes }];
          measure = pages(out.pages);
          break;
        }
        case "xlsx":
          files = [{ bytes: await buildXlsx(ir, payload, created, assets) }];
          measure = { unidad: "hoja", n: ir.hojas.length };
          break;
        case "pptx":
          files = [{ bytes: await buildPptx(ir, payload, created, assets) }];
          measure = { unidad: "diapositiva", n: ir.diapositivas.length };
          break;
        case "odt":
        case "ods":
        case "odp": {
          files = [{ bytes: await { odt: buildOdt, ods: buildOds, odp: buildOdp }[spec.formato](ir, created, assets) }];
          measure = spec.formato === "ods" ? { unidad: "hoja", n: ir.hojas.length } : spec.formato === "odp" ? { unidad: "diapositiva", n: ir.diapositivas.length } : null;
          if (drawn(ir)) notes.push("En OpenDocument las gráficas y los diagramas van como imagen: no se editan dentro del archivo. Para editarlos ahí sirven Word, Excel o PowerPoint.");
          break;
        }
        case "jsonl":
          files = tables(ir).map((h, _i, all) => ({ bytes: buildJsonl(ir, ir.hojas.indexOf(h)), ...(all.length > 1 ? { part: h.nombre } : {}) }));
          if (!files.length) throw expected("No hay ninguna tabla que guardar por líneas. Para todo el contenido sirve JSON.", 422);
          break;
        case "csv":
        case "tsv":
          // Un CSV es una sola tabla: un libro de varias hojas sale en un archivo por hoja, sin perder ninguna.
          files = tables(ir).map((h, _i, all) => ({ bytes: buildCsv(ir, spec.formato === "tsv" ? "\t" : (spec.separador ?? ","), ir.hojas.indexOf(h)), ...(all.length > 1 ? { part: h.nombre } : {}) }));
          if (!files.length) throw expected(`No hay ninguna tabla que guardar como ${spec.formato.toUpperCase()}.`, 422);
          break;
        case "png":
        case "jpg":
        case "webp":
        case "svg": {
          const figures = figuresOf(ir);
          if (!figures.length) throw expected("No hay una gráfica, tabla o diagrama que sacar como imagen. Para ver las páginas completas sirve el PDF.", 422);
          for (const f of figures) {
            const bytes = spec.formato === "svg" ? figureSvg(f) : spec.formato === "png" ? figurePng(f).bytes : (await convertImage(figurePng(f).bytes, f.name, { to: spec.formato === "jpg" ? "jpeg" : "webp" })).bytes;
            files.push({ bytes, ...(figures.length > 1 ? { part: f.name } : {}) });
          }
          break;
        }
        case "html":
          if (ir.diapositivas.length) {
            files = [{ bytes: buildHtmlDeck(ir, assets) }];
            measure = { unidad: "diapositiva", n: ir.diapositivas.length };
            break;
          }
          files = [{ bytes: buildHtml(ir, assets) }];
          break;
        default:
          files = [{ bytes: { md: buildMarkdown, txt: buildTxt, rtf: buildRtf, json: buildJson, xml: buildXml }[spec.formato](ir) }];
      }
    } catch (e) {
      if (e instanceof Error && e.message === "tiempo") throw expected("El documento tardó demasiado en armarse. Hazlo más corto o divídelo en varios.", 422);
      if (e instanceof Error && e.message === "demasiadas páginas") throw expected("El documento pasa de 400 páginas. Divídelo en varios.", 422);
      throw e;
    }
    notes.push(...review(ir, spec.formato));
    if (Date.now() > deadline) throw expected("El documento tardó demasiado en armarse. Hazlo más corto o divídelo en varios.", 422);
    for (const f of files) if (f.bytes.length > DOC_LIMITS.outputBytes) throw expected(`El archivo pesa más de ${Math.round(DOC_LIMITS.outputBytes / 1024 / 1024)} MB. Hazlo más corto o divídelo en varios.`, 422);
    return { bytes: files[0].bytes, files, sizes: Object.fromEntries([...assets].map(([k, a]) => [k, { width: a.width, height: a.height }])), ir, format: spec.formato, measure, spec, notes };
  });
}
