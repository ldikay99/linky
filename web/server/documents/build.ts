/**
 * Del pedido al archivo: valida, resuelve el contenido, lo pasa a la forma del formato pedido y lo arma. Devuelve los bytes y las
 * medidas reales (páginas, hojas o láminas) para que nadie diga un número distinto. Si la persona pidió un máximo de páginas, la
 * letra y los espacios se encogen hasta donde se siga leyendo bien.
 */
import { DOC_LIMITS, type DocFormat, type DocIR } from "../../shared/documents.js";
import { expected } from "../errors.js";
import { adapt } from "./adapt.js";
import { buildCsv } from "./csv.js";
import { buildXlsx } from "./excel.js";
import { buildMarkdown } from "./markdown.js";
import { breathe } from "./ooxml.js";
import { wordPages } from "./pages.js";
import { buildPdf } from "./pdf.js";
import { buildHtml, buildJson, buildRtf, buildTxt, buildXml } from "./plain.js";
import { buildPptx } from "./powerpoint.js";
import { SpecError, resolveDoc } from "./resolve.js";
import { describeIssues, docSpec, type DocSpec } from "./spec.js";
import { buildDocx } from "./word.js";

/** Cuánto ocupa el documento: páginas, láminas u hojas. */
export type Measure = { unidad: "página" | "diapositiva" | "hoja"; n: number };
export type BuiltFile = { bytes: Buffer; /** Parte de un documento que sale en varios archivos (las hojas de un libro, en CSV). */ part?: string };
export type Built = { bytes: Buffer; files: BuiltFile[]; ir: DocIR; format: DocFormat; measure: Measure | null; spec: DocSpec; notes: string[] };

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

/** El pedido ya validado o un error esperado con la frase que el asistente corrige. */
export function parseSpec(input: unknown): DocSpec {
  const parsed = docSpec.safeParse(input);
  if (!parsed.success) throw expected(describeIssues(parsed.error), 422);
  return parsed.data;
}

/** El contenido final en la forma de su formato: lo que se arma y lo que se muestra. */
export function contentOf(spec: DocSpec, who: { author: string; today: string }): DocIR {
  return adapt(resolveDoc(spec, who));
}

/** De la letra normal a la más chica que se sigue leyendo bien. */
const SCALES = [1, 0.95, 0.9, 0.86, 0.82, 0.78];

/** Valida, resuelve y arma el archivo. Lanza un error esperado (con la frase para corregir) si el contenido no sirve. */
export async function buildDocument(input: unknown, who: { author: string; today?: string }): Promise<Built> {
  const spec = parseSpec(input);
  return gate(async () => {
    const deadline = Date.now() + DOC_LIMITS.buildMs;
    let ir: DocIR;
    try {
      ir = contentOf(spec, { author: who.author, today: who.today ?? today() });
    } catch (e) {
      if (e instanceof SpecError) throw expected(e.message, 422);
      throw e;
    }
    await breathe();
    const created = new Date();
    const payload = { v: 1, autor: who.author, fecha: ir.fecha, spec };
    const notes: string[] = [];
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
          files = [{ bytes: await buildDocx(ir, payload, created, { scale, pages: n }) }];
          measure = pages(n);
          break;
        }
        case "pdf": {
          let out = await buildPdf(ir, created, deadline);
          for (const k of SCALES.slice(1)) {
            if (!ir.paginasMax || out.pages <= ir.paginasMax) break;
            out = await buildPdf(ir, created, deadline, k);
          }
          missed(out.pages);
          files = [{ bytes: out.bytes }];
          measure = pages(out.pages);
          break;
        }
        case "xlsx":
          files = [{ bytes: await buildXlsx(ir, payload, created) }];
          measure = { unidad: "hoja", n: ir.hojas.length };
          break;
        case "pptx":
          files = [{ bytes: await buildPptx(ir, payload, created) }];
          measure = { unidad: "diapositiva", n: ir.diapositivas.length };
          break;
        case "csv":
          // Un CSV es una sola tabla: un libro de varias hojas sale en un archivo por hoja, sin perder ninguna.
          files = ir.hojas.map((h, i) => ({ bytes: buildCsv(ir, spec.separador ?? ",", i), ...(ir.hojas.length > 1 ? { part: h.nombre } : {}) }));
          break;
        default:
          files = [{ bytes: { md: buildMarkdown, txt: buildTxt, html: buildHtml, rtf: buildRtf, json: buildJson, xml: buildXml }[spec.formato](ir) }];
      }
    } catch (e) {
      if (e instanceof Error && e.message === "tiempo") throw expected("El documento tardó demasiado en armarse. Hazlo más corto o divídelo en varios.", 422);
      if (e instanceof Error && e.message === "demasiadas páginas") throw expected("El documento pasa de 400 páginas. Divídelo en varios.", 422);
      throw e;
    }
    if (Date.now() > deadline) throw expected("El documento tardó demasiado en armarse. Hazlo más corto o divídelo en varios.", 422);
    for (const f of files) if (f.bytes.length > DOC_LIMITS.outputBytes) throw expected(`El archivo pesa más de ${Math.round(DOC_LIMITS.outputBytes / 1024 / 1024)} MB. Hazlo más corto o divídelo en varios.`, 422);
    return { bytes: files[0].bytes, files, ir, format: spec.formato, measure, spec, notes };
  });
}
