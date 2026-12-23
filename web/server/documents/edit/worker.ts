/**
 * Abre y cambia un archivo que subió la persona, en un hilo aparte con tiempo y memoria acotados (ver files/isolate.ts): si está
 * dañado o es una trampa, solo muere este hilo. Corre directo en Node: solo importa paquetes y archivos `.ts`.
 */
import { parentPort, workerData } from "node:worker_threads";
import type { Change, Fragment } from "./common.ts";
import type { ChartInfo } from "./charts.ts";
import { contentOf, type Content } from "./content.ts";
import { bookGrid, editExcel, excelCharts, outlineExcel, sheetData, type BookSheet } from "./excel.ts";
import type { Mail } from "../../files/extract/email.ts";
import { EditError, Package } from "./package.ts";
import type { PdfJob } from "./pdf.ts";
import { asPresentation, deckCharts, deckInfo, editPowerPoint, keepOnly, outlinePowerPoint, slideCount } from "./powerpoint.ts";
import { hostLook, type HostLook } from "./theme.ts";
import { editWord, outlineWord, wordCharts, wordWidth } from "./word.ts";

export type OfficeKind = "docx" | "xlsx" | "pptx";
export type OdfKind = "odt" | "ods" | "odp";
export type OldKind = "doc" | "xls" | "ppt" | "rtf";
export type EditJob =
  | { op: "leer"; kind: OfficeKind; full?: boolean; only?: string }
  | { op: "html"; what: "leer" | "cambiar" | "contenido"; full?: boolean; only?: string; changes?: Change[]; fragments?: Array<Fragment | null> }
  | { op: "contenido"; kind: OfficeKind | OdfKind | OldKind }
  | { op: "odf"; kind: OdfKind; changes: Change[] }
  | { op: "correo"; kind: "eml" | "msg" }
  | { op: "datos"; kind: OfficeKind; sheet?: string }
  | { op: "cambiar"; kind: OfficeKind; changes: Change[]; fragments: Array<Fragment | null>; /** Deja solo las láminas nuevas. */ template?: boolean; /** Lo armó Linky con lo que leyó del libro (setWorkbookCells). */ own?: true }
  | { op: "pdf"; job: PdfJob }
  /** Un Excel completo, celda por celda (Excel guardado en Drive). */
  | { op: "libro" };
export type Info = { look: HostLook; width?: number; charts: Array<ChartInfo & { ref: string }>; deck?: ReturnType<typeof deckInfo>; sheet?: ReturnType<typeof sheetData> };
export type EditResult =
  | { ok: true; bytes?: Uint8Array; files?: Array<{ bytes: Uint8Array; name: string; pages: number }>; done?: string[]; outline?: string[]; info?: Info; content?: Content; mail?: Mail; text?: string; size?: { unidad: string; n: number }; pending?: number; changed?: string[]; pages?: number; kept?: string[]; book?: BookSheet[] }
  | { ok: false; why: string };

async function run(bytes: Uint8Array, job: EditJob, others: Uint8Array[]): Promise<EditResult> {
  if (job.op === "pdf") {
    // La biblioteca de PDF pesa: se carga solo cuando hace falta, para que cambiar un Word no la espere.
    const { editPdf, pdfInfo } = await import("./pdf.ts");
    return job.job.accion === "leer" ? { ok: true, ...(await pdfInfo(bytes)) } : { ok: true, ...(await editPdf(bytes, job.job, others)) };
  }
  if (job.op === "html") {
    const { editHtml, htmlContent, outlineHtml } = await import("./html.ts");
    const src = new TextDecoder().decode(bytes);
    if (job.what === "leer") return { ok: true, outline: outlineHtml(src, { full: job.full, only: job.only }) };
    if (job.what === "contenido") return { ok: true, content: htmlContent(src) };
    const r = editHtml(src, job.changes ?? [], job.fragments ?? []);
    return { ok: true, text: r.src, done: r.done, outline: outlineHtml(r.src), ...(r.slides ? { size: { unidad: "diapositiva", n: r.slides } } : {}) };
  }
  if (job.op === "correo") {
    if (job.kind === "msg") return { ok: true, mail: (await import("../../files/extract/ole.ts")).openMsg(bytes) };
    return { ok: true, mail: (await import("../../files/extract/email.ts")).openEml(bytes) };
  }
  if (job.op === "contenido" && (job.kind === "doc" || job.kind === "xls" || job.kind === "ppt" || job.kind === "rtf")) return { ok: true, content: (await import("./old.ts")).oldContent(bytes, job.kind) };
  const pkg = new Package(bytes);
  if (job.op === "libro") return { ok: true, book: bookGrid(pkg) };
  if (job.op === "odf") {
    const { editOdf } = await import("./odf.ts");
    const r = editOdf(pkg, job.kind, job.changes);
    const changed = pkg.changed();
    return { ok: true, bytes: pkg.save(), changed, ...r };
  }
  if (job.op === "contenido" && (job.kind === "odt" || job.kind === "ods" || job.kind === "odp")) return { ok: true, content: (await import("./odf.ts")).odfContent(pkg, job.kind) };
  if (job.op === "leer") return { ok: true, outline: outlineOf(pkg, job.kind, { full: job.full, only: job.only }) };
  if (job.op === "contenido") return { ok: true, content: contentOf(pkg, job.kind as OfficeKind) };
  if (job.op === "datos")
    return {
      ok: true,
      info: {
        look: hostLook(pkg, job.kind),
        charts: job.kind === "docx" ? wordCharts(pkg) : job.kind === "xlsx" ? excelCharts(pkg) : deckCharts(pkg),
        ...(job.kind === "docx" ? { width: wordWidth(pkg) } : {}),
        ...(job.kind === "pptx" ? { deck: deckInfo(pkg) } : {}),
        ...(job.kind === "xlsx" ? { sheet: sheetData(pkg, job.sheet) } : {}),
      },
    };
  let done: string[];
  let pending = 0;
  if (job.kind === "docx") done = editWord(pkg, job.changes, job.fragments);
  else if (job.kind === "xlsx") ({ done, pending } = editExcel(pkg, job.changes, job.fragments, job.own === true));
  else {
    done = editPowerPoint(pkg, job.changes, job.fragments);
    if (job.template) (keepOnly(pkg, job.changes.length), asPresentation(pkg));
  }
  const changed = pkg.changed();
  return { ok: true, bytes: pkg.save(), done, pending, changed, outline: outlineOf(pkg, job.kind, {}), ...(job.kind === "pptx" ? { size: { unidad: "diapositiva", n: slideCount(pkg) } } : {}) };
}
const outlineOf = (pkg: Package, kind: OfficeKind, o: { full?: boolean; only?: string }) => (kind === "docx" ? outlineWord(pkg, o) : kind === "xlsx" ? outlineExcel(pkg, o) : outlinePowerPoint(pkg, o));

const { bytes, job, others } = workerData as { bytes: Uint8Array; job: EditJob; others?: Uint8Array[] };
run(bytes, job, others ?? []).then(
  (r) => parentPort!.postMessage(r),
  (e: Error) => parentPort!.postMessage({ ok: false, why: e instanceof EditError ? e.message : "failure" in e ? (e.failure === "heavy" ? "el archivo es demasiado pesado para cambiarlo" : "el archivo está dañado") : e.name === "BadXml" || /invalid|corrupt|parse/i.test(e.message) ? "el archivo está dañado o tiene una forma que no se puede cambiar sin riesgo" : `no se pudo cambiar: ${e.name}`, ...(process.env.LINKY_DEBUG_EDIT ? { stack: e.stack } : {}) } as EditResult),
);
