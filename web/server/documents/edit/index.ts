/**
 * Documentos que subió la persona: se leen, se cambian en su sitio y se rehacen en otro formato. Aquí, en el servidor, se arma lo nuevo;
 * el archivo ajeno solo se abre en el hilo aislado (worker.ts).
 */
import { parseColor } from "../../../shared/colors.js";
import type { DocFormat } from "../../../shared/documents.js";
import { expected } from "../../errors.js";
import { createIsolate, IsolateError } from "../../files/isolate.js";
import { prepareImage, type ReadImage } from "../images/index.js";
import type { Change, Fragment } from "./common.js";
import type { Content } from "./content.js";
import { fragmentFor, needsInfo, normalizeLook, type Source } from "./fragments.js";
import { EditError } from "./package.js";
import { inPlace } from "./odf.js";
import type { PdfJob, PdfMark, PdfStep } from "./pdf.js";
import { closeText, editCsv, editText, openText, outlineCsv, outlineText, parseCsv, separatorOf } from "./plain.js";
import type { Mail } from "../../files/extract/email.js";
import type { EditJob, EditResult, Info, OdfKind, OfficeKind, OldKind } from "./worker.js";
import type { BookSheet } from "./excel.js";

export type Uploaded = { id: string; name: string; mediaType: string; bytes: Buffer };
export type Kind = { office: OfficeKind } | { text: "csv" | "md" | "texto" } | { web: true } | { pdf: true } | { old: OldKind } | { odf: OdfKind } | { mail: "eml" | "msg" } | { image: true } | null;
/** Lo que queda de un cambio: uno o varios archivos y qué pasó. */
export type Edited = { ext: string; files: Array<{ bytes: Buffer; part?: string }>; done: string[]; outline: string[]; size?: { unidad: string; n: number }; notes: string[] };

const isolate = createIsolate({ concurrency: 2, timeoutMs: 60_000, memoryMb: 1024 });
const WORKER = new URL("./worker.ts", import.meta.url);
const ext = (name: string) => /\.([a-z0-9]{1,8})$/i.exec(name)?.[1].toLowerCase() ?? "";
const OFFICE: Record<string, OfficeKind> = { docx: "docx", docm: "docx", dotx: "docx", xlsx: "xlsx", xlsm: "xlsx", xltx: "xlsx", pptx: "pptx", pptm: "pptx", potx: "pptx", ppsx: "pptx" };
const OLD: Record<string, OldKind> = { rtf: "rtf", doc: "doc", dot: "doc", xls: "xls", xlt: "xls", ppt: "ppt", pot: "ppt", pps: "ppt" };
const ODF: Record<string, OdfKind> = { odt: "odt", ott: "odt", ods: "ods", ots: "ods", odp: "odp", otp: "odp" };
/** El formato en que vuelve un archivo que se rehace: el suyo si se puede escribir; si no, el de hoy. */
export function remade(f: Pick<Uploaded, "name" | "mediaType">): DocFormat | null {
  const k = kindOf(f);
  return k && "old" in k ? ({ doc: "docx", xls: "xlsx", ppt: "pptx", rtf: "rtf" } as const)[k.old] : k && "odf" in k ? k.odf : null;
}
/** ¿Estos cambios se hacen en el archivo tal como está? Si no, se rehace con su contenido. */
export function editsInPlace(f: Pick<Uploaded, "name" | "mediaType">, changes: Change[]): boolean {
  const k = kindOf(f);
  if (k && "old" in k) return false;
  return !k || !("odf" in k) || inPlace(k.odf, changes);
}
const TEXT = new Set(["txt", "log", "json", "jsonl", "ndjson", "xml", "yaml", "yml", "ini", "sql", "js", "ts", "css", "py", "srt", "ics", "vcf", "svg", "tex", "rst"]);

export function kindOf(f: Pick<Uploaded, "name" | "mediaType">): Kind {
  const x = ext(f.name);
  if (OFFICE[x]) return { office: OFFICE[x] };
  if (x === "pdf" || f.mediaType === "application/pdf") return { pdf: true };
  if (x === "html" || x === "htm") return { web: true };
  if (x === "csv" || x === "tsv") return { text: "csv" };
  if (x === "md" || x === "markdown") return { text: "md" };
  if (OLD[x]) return { old: OLD[x] };
  if (ODF[x]) return { odf: ODF[x] };
  if (x === "eml" || x === "msg") return { mail: x };
  if (f.mediaType.startsWith("image/") && x !== "svg") return { image: true };
  return TEXT.has(x) || f.mediaType.startsWith("text/") ? { text: "texto" } : null;
}

async function ask(f: Pick<Uploaded, "name" | "bytes">, job: EditJob, others: Uint8Array[] = []): Promise<Extract<EditResult, { ok: true }>> {
  let r: EditResult;
  try {
    r = await isolate.run<EditResult>({ bytes: f.bytes, job, others }, { entry: WORKER });
  } catch (e) {
    if (!(e instanceof IsolateError)) throw e;
    r = { ok: false, why: e.reason === "crash" ? "el archivo está dañado" : "el archivo es demasiado pesado para cambiarlo" };
  }
  if (!r.ok) throw expected(`«${f.name}»: ${r.why}.`.replace(/\.\.$/, "."), 422);
  return r;
}
/** Un Excel guardado en Drive, celda por celda: se abre en el hilo aislado como cualquier archivo ajeno. */
export async function workbookGrid(name: string, bytes: Buffer): Promise<BookSheet[]> {
  return (await ask({ name, bytes }, { op: "libro" })).book ?? [];
}
/** Cambia celdas de un Excel ajeno sin tocar lo demás: formato, colores, combinadas, condicionales, validaciones y fórmulas. */
export async function setWorkbookCells(name: string, bytes: Buffer, changes: Change[]): Promise<{ bytes: Buffer; pending: number }> {
  const r = await ask({ name, bytes }, { op: "cambiar", kind: "xlsx", changes, fragments: changes.map(() => null), own: true });
  return { bytes: Buffer.from(r.bytes!), pending: r.pending ?? 0 };
}
const refuse = (f: Uploaded, k: Kind): never => {
  if (k && "old" in k) throw expected(`«${f.name}» está en un formato que no se escribe: se cambia rehaciéndolo con su contenido en ${remade(f)}.`, 422);
  if (k && "mail" in k) throw expected(`«${f.name}» es un correo: un correo recibido no se cambia. Con correo_crear y su id se arma un borrador nuevo con lo que dice.`, 422);
  if (k && "image" in k) throw expected(`«${f.name}» es una imagen: aquí se pasa a otro formato («formato»: png, jpg o webp) o entra en un documento; su dibujo no se edita.`, 422);
  if (k && "pdf" in k) throw expected(`«${f.name}» es un PDF: su texto no se edita en el sitio. Con pdf_cambiar se puede unir, dividir, ordenar, girar o quitar páginas y poner encima un texto, un sello, números o una firma; para cambiar lo que dice, se lee y se rehace en Word o en otro PDF.`, 422);
  throw expected(`«${f.name}» no es un archivo que se pueda cambiar aquí.`, 422);
};

export async function outlineUploaded(f: Uploaded, only?: string[]): Promise<string[]> {
  const k = kindOf(f);
  const full = Boolean(only?.length);
  if (k && "office" in k) {
    const r = await ask(f, { op: "leer", kind: k.office, full, ...(only?.length === 1 && only[0] !== "doc" && /^[hd]\d+$/i.test(only[0]) ? { only: only[0].toLowerCase() } : {}) });
    const list = r.outline ?? [];
    if (!only?.length || only.includes("doc") || k.office !== "docx") return list;
    // De un Word, solo las piezas pedidas (con las filas de una tabla).
    const want = new Set(only.map((x) => x.toLowerCase()));
    let keep = false;
    return list.filter((l) => (l.startsWith("  ") ? keep : (keep = want.has(l.split(" ")[0]))));
  }
  if (k && "mail" in k) {
    const m = await mailOf(f);
    return [...m.head.map(([a, b]) => `${a}: ${b}`), ...m.files.map((x) => `Adjunto: ${x.name}`), "", m.text.slice(0, full ? 60_000 : 4_000)];
  }
  if (k && "image" in k) return ["Imagen"];
  if (k && "web" in k) return (await web(f, { op: "html", what: "leer", full, ...(only?.length === 1 && /^d\d+$/i.test(only[0]) ? { only: only[0].toLowerCase() } : {}) })).outline ?? [];
  if (k && "text" in k) {
    const { text } = guard(f, () => openText(f.bytes));
    return k.text === "csv" ? outlineCsv(text, full) : outlineText(text, full);
  }
  if (k && "pdf" in k) return [`PDF de ${(await ask(f, { op: "pdf", job: { accion: "leer" } })).pages} páginas`];
  return refuse(f, k);
}
/** El hilo recibe el HTML siempre en UTF-8; al guardarlo vuelve a su codificación. */
const web = (f: Uploaded, job: Extract<EditJob, { op: "html" }>) => ask({ name: f.name, bytes: Buffer.from(guard(f, () => openText(f.bytes)).text, "utf8") }, job);
/** Los colores que se cambian en una página, por nombre o código. */
function pageColors(c: Change): Change {
  const v = c.valores?.colores;
  if (c.accion !== "poner" || !v || typeof v !== "object" || Array.isArray(v)) return c;
  const one = (x: string) => {
    const rgb = parseColor(x);
    if (!rgb) throw expected(`No conozco el color «${x}»: usa su nombre o su código, por ejemplo #1F5FA8.`, 422);
    return rgb;
  };
  return { ...c, valores: { ...c.valores, colores: Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([a, b]) => [`#${one(a)}`, one(String(b))])) } };
}
function guard<T>(f: Pick<Uploaded, "name">, run: () => T): T {
  try {
    return run();
  } catch (e) {
    if (e instanceof EditError) throw expected(`«${f.name}»: ${e.message}.`, 422);
    throw e;
  }
}

export async function changeUploaded(f: Uploaded, raw: Change[], who: { author: string; today: string; image: ReadImage }): Promise<Edited> {
  const k = kindOf(f);
  const notes: string[] = [];
  if (k && "text" in k) {
    return guard(f, () => {
      const { text, coding } = openText(f.bytes);
      const r = k.text === "csv" ? editCsv(text, raw) : editText(text, raw, k.text === "md");
      if (ext(f.name) === "json") {
        try {
          JSON.parse(r.text);
        } catch {
          notes.push("El JSON quedó con un error de forma: revisa comas y comillas.");
        }
      }
      return { ext: ext(f.name) || "txt", files: [{ bytes: Buffer.from(closeText(r.text, coding)) }], done: r.done, outline: k.text === "csv" ? outlineCsv(r.text) : outlineText(r.text), notes };
    });
  }
  if (k && "web" in k) {
    const changes = raw.map((c) => normalizeLook(pageColors(c)));
    const fragments = await Promise.all(changes.map(async (c): Promise<Fragment | null> => {
      const id = c.valores?.archivo ?? c.valores?.firma;
      if (typeof id !== "string" || (c.accion !== "poner" && c.accion !== "agregar")) return null;
      const i = await who.image(id);
      if (!i) throw expected(`No está el adjunto ${id}: usa el id de una imagen de esta conversación.`, 422);
      const a = await prepareImage(i.bytes, i.name, typeof c.valores?.firma === "string");
      return { body: "", said: "", ns: {}, rels: [], parts: [], image: { bytes: a.bytes, type: a.type, width: a.width, height: a.height, name: i.name } };
    }));
    const r = await web(f, { op: "html", what: "cambiar", changes, fragments });
    return { ext: ext(f.name), files: [{ bytes: Buffer.from(closeText(r.text!, guard(f, () => openText(f.bytes)).coding)) }], done: r.done ?? [], outline: r.outline ?? [], ...(r.size ? { size: r.size } : {}), notes };
  }
  if (k && "odf" in k) {
    const r = await ask(f, { op: "odf", kind: k.odf, changes: raw });
    if (r.pending) notes.push(`${r.pending} ${r.pending === 1 ? "fórmula usa funciones que calcula" : "fórmulas usan funciones que calculan"} el programa: su valor aparece al abrir el archivo.`);
    return { ext: ext(f.name), files: [{ bytes: Buffer.from(r.bytes!) }], done: r.done ?? [], outline: [], notes };
  }
  if (!k || !("office" in k)) return refuse(f, k);
  const kind = k.office;
  const changes = raw.map(normalizeLook);
  let fragments: Array<Fragment | null> = changes.map(() => null);
  if (needsInfo(kind, changes) || changes.some((c) => c.accion === "poner" && (c.valores?.archivo || c.valores?.firma))) fragments = await build(f, kind, changes, who, notes);
  const r = await ask(f, { op: "cambiar", kind, changes, fragments });
  if (r.pending) notes.push(`${r.pending} ${r.pending === 1 ? "fórmula usa funciones que calcula Excel: su valor aparece" : "fórmulas usan funciones que calcula Excel: su valor aparece"} al abrir el archivo.`);
  return { ext: ext(f.name), files: [{ bytes: Buffer.from(r.bytes!) }], done: r.done ?? [], outline: r.outline ?? [], ...(r.size ? { size: r.size } : {}), notes };
}

async function build(f: Uploaded, kind: OfficeKind, changes: Change[], who: { author: string; today: string; image: ReadImage }, notes: string[]): Promise<Array<Fragment | null>> {
  const { info } = await ask(f, { op: "datos", kind });
  const out: Array<Fragment | null> = [];
  // Una gráfica lee el libro como queda después de los cambios que van antes que ella, no como llegó. «h2» es siempre la segunda hoja
  // del archivo original, aunque en la misma llamada se le cambie el nombre o el lugar.
  const before = async (raw: string): Promise<Info & { at: string }> => {
    const i = out.length;
    if (kind !== "xlsx") return { ...info!, at: raw };
    const names = info!.sheet!.names;
    const ref = raw.trim().replace(/!.*$/, "");
    const part = /\.[gi]\d+$/i.exec(ref)?.[0] ?? "";
    const own = ref.slice(0, ref.length - part.length);
    const first = /^h(\d+)$/i.exec(own);
    let name = first ? (names[Number(first[1]) - 1] ?? own) : own;
    for (const c of changes.slice(0, i)) if (c.accion === "poner" && typeof c.valores?.nombre === "string" && [name.toLowerCase(), `h${names.indexOf(name) + 1}`].includes((c.en ?? "").toLowerCase())) name = c.valores.nombre;
    const now = i ? { ...f, bytes: Buffer.from((await ask(f, { op: "cambiar", kind, changes: changes.slice(0, i), fragments: out })).bytes!) } : f;
    const r = (await ask(now, { op: "datos", kind, sheet: name })).info!;
    return { ...r, at: `h${r.sheet!.names.findIndex((x) => x.toLowerCase() === name.toLowerCase()) + 1}${part.toLowerCase()}` };
  };
  const source: Source = { info: info!, kind, ...who, notes, before };
  for (const [i, c] of changes.entries()) {
    try {
      out.push(await fragmentFor(c, source));
    } catch (e) {
      if (changes.length > 1 && e instanceof Error) e.message = `cambio ${i + 1}: ${e.message}`;
      throw e;
    }
  }
  return out;
}

/** Láminas nuevas con el diseño de la plantilla de la persona: sus fondos, su letra, sus colores y sus marcadores. */
export async function fromTemplate(f: Uploaded, slides: Array<Record<string, unknown>>, who: { author: string; today: string; image: ReadImage }): Promise<Edited> {
  const k = kindOf(f);
  if (!k || !("office" in k) || k.office !== "pptx") throw expected(`«${f.name}» no es una plantilla de PowerPoint (.pptx o .potx).`, 422);
  const notes: string[] = [];
  const changes: Change[] = slides.map((valores) => ({ accion: "agregar", valores }));
  const r = await ask(f, { op: "cambiar", kind: "pptx", changes, fragments: await build(f, "pptx", changes, who, notes), template: true });
  return { ext: "pptx", files: [{ bytes: Buffer.from(r.bytes!) }], done: [], outline: r.outline ?? [], ...(r.size ? { size: r.size } : {}), notes };
}

/** Su contenido como lo arma Linky, para entregarlo en otro formato. Lo que no se puede llevar va en `lost`. */
export async function contentUploaded(f: Uploaded, format: DocFormat): Promise<{ spec: Record<string, unknown>; lost: string[]; images: NonNullable<Content["images"]> }> {
  const k = kindOf(f);
  const titulo = f.name.replace(/\.[a-z0-9]+$/i, "").slice(0, 160);
  const spec = (c: Content) => ({ spec: { formato: format, titulo: c.titulo ?? titulo, autoria: false, ...(c.secciones ? { secciones: c.secciones } : c.hojas ? { hojas: c.hojas } : { diapositivas: c.diapositivas }) }, lost: c.lost, images: c.images ?? [] });
  if (k && "office" in k) return spec((await ask(f, { op: "contenido", kind: k.office })).content!);
  if (k && ("old" in k || "odf" in k)) return spec((await ask(f, { op: "contenido", kind: "old" in k ? k.old : k.odf })).content!);
  if (k && "mail" in k) {
    const m = await mailOf(f);
    return spec({ titulo: m.head.find(([a]) => a === "Asunto")?.[1].slice(0, 160) || titulo, secciones: [{ titulo: "", bloques: [...(m.head.length ? [{ tipo: "parrafo", texto: m.head.filter(([a]) => a !== "Asunto").map(([a, b]) => `**${a}:** ${b.replace(/\*/g, "")}`).join("\n"), estilo: "nota" }] : []), ...(fromMarkdown(m.text || "(sin texto)", false).secciones as Array<{ bloques: unknown[] }>).flatMap((s) => s.bloques)] }], lost: m.files.length ? [`${m.files.length} ${m.files.length === 1 ? "adjunto" : "adjuntos"}`] : [] });
  }
  if (k && "image" in k) return spec({ secciones: [{ titulo: "", bloques: [{ tipo: "imagen", archivo: f.id }] }], lost: [] });
  if (k && "web" in k) return spec((await web(f, { op: "html", what: "contenido" })).content!);
  if (k && "text" in k) {
    const { text } = guard(f, () => openText(f.bytes));
    if (k.text === "csv") {
      const rows = parseCsv(text, separatorOf(text)).map((l) => l.fields.map((x) => x.value.trim()));
      const wide = rows[0]?.length ?? 0;
      const number = (s: string) => /^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(s);
      // Un código con ceros delante o un teléfono largo es texto, no un número.
      const numeric = Array.from({ length: wide }, (_, j) => rows.slice(1).some((r) => r[j]) && rows.slice(1).every((r) => !r[j] || number(r[j])));
      return spec({ hojas: [{ nombre: titulo.replace(/[[\]:*?/\\]/g, " ").slice(0, 31) || "Datos", columnas: (rows[0] ?? []).map((t, j) => ({ titulo: t.slice(0, 80) || `Columna ${j + 1}` })), filas: rows.slice(1).map((r) => Array.from({ length: wide }, (_, j) => (!r[j] ? null : numeric[j] ? Number(r[j]) : r[j]))) }], lost: [] });
    }
    return spec(fromMarkdown(text, k.text === "md"));
  }
  return refuse(f, k);
}

/** Un correo recibido o un borrador, leído en el hilo aislado. */
export async function mailOf(f: Uploaded): Promise<Mail> {
  const k = kindOf(f);
  if (!k || !("mail" in k)) throw expected(`«${f.name}» no es un correo.`, 422);
  return (await ask(f, { op: "correo", kind: k.mail })).mail!;
}

/** Markdown (o texto corrido) en secciones, listas y tablas. */
function fromMarkdown(text: string, md: boolean): Content {
  const secciones: Array<{ titulo: string; bloques: Array<Record<string, unknown>> }> = [{ titulo: "", bloques: [] }];
  let titulo: string | undefined;
  const now = () => secciones[secciones.length - 1].bloques;
  for (const raw of text.replace(/\r\n/g, "\n").split(/\n{2,}/)) {
    const lines = raw.split("\n").filter((l) => l.trim());
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const h = md ? /^(#{1,6})\s+(.*?)\s*#*$/.exec(l) : null;
      const item = /^\s*(?:([-*•])|(\d+)[.)])\s+(.+)$/.exec(l);
      const last = now().at(-1);
      if (h) {
        const t = h[2].replace(/\*\*?/g, "").slice(0, 160);
        if (h[1].length === 1 && !titulo && secciones.length === 1 && !now().length) titulo = t;
        else if (h[1].length <= 2) secciones.push({ titulo: t, bloques: [] });
        else now().push({ tipo: "subtitulo", texto: t });
      } else if (item) {
        if (last?.tipo === "lista" && last.ordenada === Boolean(item[2])) (last.items as string[]).push(item[3]);
        else now().push({ tipo: "lista", items: [item[3]], ordenada: Boolean(item[2]) });
      } else if (md && /^\s*\|.*\|\s*$/.test(l) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? "")) {
        const cells = (x: string) => x.trim().slice(1, -1).split("|").map((c) => c.trim());
        const head = cells(l);
        const filas: Array<Array<string | number | null>> = [];
        for (i += 2; i < lines.length && /^\s*\|/.test(lines[i]); i++) filas.push(head.map((_, j) => ((c) => (!c ? null : /^-?\d+(\.\d+)?$/.test(c) ? Number(c) : c))(cells(lines[i])[j])));
        i--;
        now().push({ tipo: "tabla", columnas: head.map((t, j) => ({ titulo: t || `Columna ${j + 1}` })), filas });
      } else if (i > 0 && last?.tipo === "parrafo") last.texto = `${String(last.texto)}${md ? " " : "\n"}${l.trim()}`;
      else now().push({ tipo: "parrafo", texto: l.trim() });
    }
  }
  return { ...(titulo ? { titulo } : {}), secciones: secciones.filter((s) => s.titulo || s.bloques.length), lost: [] };
}

// ---- PDF
type Step = Record<string, unknown> & { accion?: unknown };
const pagesOf = (v: unknown) => (Array.isArray(v) ? v.map(Number) : typeof v === "number" ? [v] : undefined);
/** Pasos sobre un PDF (o una imagen, que entra como una página). */
export async function changePdf(f: Uploaded, steps: Step[], read: ReadImage): Promise<Edited> {
  const others: Uint8Array[] = [];
  const isImage = (x: { mediaType: string }) => x.mediaType.startsWith("image/");
  const add = async (id: string): Promise<{ archivo: number; nombre: string; imagen?: "png" | "jpeg" }> => {
    const o = await read(id);
    if (!o) throw expected(`No está el archivo ${id} en esta cuenta.`, 404);
    if (isImage(o)) {
      const a = await prepareImage(o.bytes, o.name);
      return { archivo: others.push(a.bytes) - 1, nombre: o.name, imagen: a.type };
    }
    if (o.mediaType !== "application/pdf") throw expected(`«${o.name}» no es un PDF ni una imagen: pásalo primero a PDF con documento_cambiar.`, 422);
    return { archivo: others.push(o.bytes) - 1, nombre: o.name };
  };
  const pasos: PdfStep[] = [];
  let base = f.bytes as Uint8Array;
  let image: "png" | "jpeg" | undefined;
  if (isImage(f)) {
    const a = await prepareImage(f.bytes, f.name);
    [base, image] = [a.bytes, a.type];
  } else if (!("pdf" in (kindOf(f) ?? {}))) throw expected(`«${f.name}» no es un PDF: pásalo primero a PDF con documento_cambiar.`, 422);
  for (const [i, s] of steps.entries()) {
    const bad = (why: string): never => {
      throw expected(`paso ${i + 1}: ${why}`, 422);
    };
    const paginas = pagesOf(s.paginas);
    switch (s.accion) {
      case "unir": {
        const ids = Array.isArray(s.archivos) ? s.archivos.map(String) : typeof s.archivo === "string" ? [s.archivo] : bad("«archivos» lleva los ids que se unen, en orden");
        let at = typeof s.despues === "number" ? s.despues : undefined;
        for (const id of ids) {
          pasos.push({ accion: "unir", ...(await add(id)), ...(paginas && ids.length === 1 ? { paginas } : {}), ...(at === undefined ? {} : { despues: at }) });
          if (at !== undefined) at += paginas?.length ?? 1;
        }
        break;
      }
      case "quitar":
      case "dejar":
      case "ordenar":
        pasos.push({ accion: s.accion, paginas: paginas?.length ? paginas : bad("falta «paginas»") });
        break;
      case "girar":
        pasos.push({ accion: "girar", grados: typeof s.grados === "number" ? s.grados : 90, ...(paginas ? { paginas } : {}) });
        break;
      case "dividir":
        pasos.push({ accion: "dividir", ...(Array.isArray(s.partes) ? { partes: s.partes.map((p) => pagesOf(p) ?? bad("cada parte es una lista de páginas")) } : { cada: typeof s.cada === "number" ? Math.max(1, Math.trunc(s.cada)) : 1 }) });
        break;
      case "poner": {
        const tipo = String(s.tipo ?? (s.firma ? "firma" : s.archivo ? "imagen" : "texto"));
        if (!["texto", "sello", "marca_de_agua", "numeros", "imagen", "firma"].includes(tipo)) bad("«tipo» es texto, sello, marca_de_agua, numeros, imagen o firma");
        const num = (k: string) => (typeof s[k] === "number" ? { [k]: s[k] as number } : {});
        const marca: PdfMark = { tipo: (tipo === "firma" ? "imagen" : tipo) as PdfMark["tipo"], ...(typeof s.texto === "string" ? { texto: s.texto.slice(0, 500) } : {}), ...(typeof s.lugar === "string" ? { lugar: s.lugar } : {}), ...(typeof s.sobre === "string" ? { sobre: s.sobre } : {}), ...num("x"), ...num("y"), ...num("ancho"), ...num("tamano") };
        if (typeof s.color === "string") marca.color = normalizeLook({ accion: "poner", valores: { color: s.color } }).valores!.color as string;
        if (marca.tipo === "imagen") {
          const id = String(s.firma ?? s.archivo ?? "");
          const o = (await read(id)) ?? bad(`no está el adjunto «${id}»: usa el id de la imagen o de la firma que entregó la persona`);
          marca.image = { ...(await prepareImage(o.bytes, o.name, tipo === "firma")), name: o.name };
        } else if (!marca.texto && tipo !== "numeros") bad("falta «texto»");
        pasos.push({ accion: "poner", marca, ...(paginas ? { paginas } : {}) });
        break;
      }
      default:
        bad("«accion» es unir, dividir, dejar, quitar, ordenar, girar o poner");
    }
  }
  if (!pasos.length && !image) throw expected("Di qué se hace con el PDF en «pasos».", 422);
  const job: PdfJob = { accion: "cambiar", pasos, ...(image ? { imagen: image } : {}) };
  const r = await ask({ name: f.name, bytes: Buffer.from(base) }, { op: "pdf", job }, others);
  return { ext: "pdf", files: r.files ? r.files.map((x) => ({ bytes: Buffer.from(x.bytes), part: x.name })) : [{ bytes: Buffer.from(r.bytes!) }], done: r.done ?? [], outline: [], ...(r.size ? { size: r.size } : {}), notes: [] };
}
