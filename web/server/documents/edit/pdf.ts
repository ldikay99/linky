/**
 * Lo que se puede hacer con un PDF ajeno sin rehacerlo: unir, dividir, ordenar, girar y quitar páginas, y poner encima un texto, un
 * sello, números de página o una imagen. Su contenido escrito no se cambia. Corre en el hilo aislado (ver worker.ts).
 */
import { createRequire } from "node:module";
import path from "node:path";
import type * as Lib from "@cantoo/pdf-lib";
import { EditError } from "./package.ts";

const require = createRequire(import.meta.url);
// El paquete en un solo archivo: el hilo arranca en una décima de segundo en vez de leer cientos de módulos.
const { PDFDocument, StandardFonts, degrees, rgb } = require(path.join(path.dirname(require.resolve("@cantoo/pdf-lib")), "../dist/pdf-lib.min.js")) as typeof Lib;
type PDFDocument = Lib.PDFDocument;
type PDFFont = Lib.PDFFont;
type PDFPage = Lib.PDFPage;

export type PdfMark = {
  tipo: "texto" | "sello" | "marca_de_agua" | "numeros" | "imagen";
  texto?: string;
  /** arriba | abajo | centro, con izquierda | derecha. */
  lugar?: string;
  /** Desde arriba a la izquierda, en cm. */
  x?: number;
  y?: number;
  ancho?: number;
  tamano?: number;
  color?: string;
  /** Encima de este texto de la página, por ejemplo el nombre que va bajo la línea de firma. */
  sobre?: string;
  image?: { bytes: Uint8Array; type: "png" | "jpeg"; width: number; height: number; name: string };
};
export type PdfStep =
  | { accion: "unir"; archivo: number; nombre: string; imagen?: "png" | "jpeg"; paginas?: number[]; despues?: number }
  | { accion: "quitar" | "dejar"; paginas: number[] }
  | { accion: "girar"; paginas?: number[]; grados: number }
  | { accion: "ordenar"; paginas: number[] }
  | { accion: "dividir"; cada?: number; partes?: number[][] }
  | { accion: "poner"; paginas?: number[]; marca: PdfMark };
export type PdfJob = { accion: "leer" } | { accion: "cambiar"; pasos: PdfStep[]; /** El archivo de partida es una imagen. */ imagen?: "png" | "jpeg" };

const MAX_PAGES = 3_000;
async function open(bytes: Uint8Array, name = "el PDF"): Promise<PDFDocument> {
  let d: PDFDocument;
  try {
    d = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (e) {
    throw new EditError(/encrypt|password/i.test((e as Error).message) ? `${name} tiene contraseña: quítasela y súbelo de nuevo` : `${name} está dañado`);
  }
  if (d.getPageCount() > MAX_PAGES) throw new EditError(`${name} tiene más de ${MAX_PAGES} páginas`);
  return d;
}

/** Una imagen como página: del tamaño carta, derecha o acostada según la imagen, con un margen pequeño. */
async function fromImage(bytes: Uint8Array, type: "png" | "jpeg"): Promise<PDFDocument> {
  const d = await PDFDocument.create();
  const i = type === "png" ? await d.embedPng(bytes) : await d.embedJpg(bytes);
  const [w, h] = i.width > i.height ? [792, 612] : [612, 792];
  const k = Math.min((w - 36) / i.width, (h - 36) / i.height);
  d.addPage([w, h]).drawImage(i, { x: (w - i.width * k) / 2, y: (h - i.height * k) / 2, width: i.width * k, height: i.height * k });
  return d;
}

/** Un lugar de la página y cuánto hay libre desde ahí hacia la derecha y hacia arriba. */
type Spot = { page: number; x: number; y: number; w: number; h: number };

/** Dónde está un texto: la última vez que aparece, en puntos desde abajo a la izquierda de la página como se ve. */
async function locate(bytes: Uint8Array, text: string, pages?: number[]): Promise<Spot | null> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: false, disableFontFace: true, verbosity: 0 }).promise;
  const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  try {
    for (let p = doc.numPages; p >= 1; p--) {
      if (pages && !pages.includes(p)) continue;
      const page = await doc.getPage(p);
      const view = page.getViewport({ scale: 1 });
      type Item = { text: string; x: number; y: number; w: number };
      const items = (await page.getTextContent()).items.flatMap((t): Item[] => {
        if (!("str" in t) || !t.str.trim()) return [];
        const [x, y] = view.convertToViewportPoint(t.transform[4], t.transform[5]);
        return [{ text: t.str, x, y: view.height - y, w: t.width }];
      });
      // Los pedazos de un mismo renglón se juntan para encontrar un texto partido.
      const lines = new Map<number, Item[]>();
      for (const i of items) lines.set(Math.round(i.y / 3), [...(lines.get(Math.round(i.y / 3)) ?? []), i]);
      for (const row of [...lines.values()].sort((a, b) => a[0].y - b[0].y)) {
        row.sort((a, b) => a.x - b.x);
        if (!norm(row.map((i) => i.text).join(" ")).includes(norm(text)) && !norm(row.map((i) => i.text).join("")).includes(norm(text))) continue;
        const own = row.find((i) => norm(i.text).includes(norm(text))) ?? row.find((i) => norm(text).startsWith(norm(i.text))) ?? row[0];
        // Una línea de guiones cerca (encima, o a la derecha en el mismo renglón) es donde se firma.
        const rule = items.filter((i) => /_{4,}/.test(i.text) && i.y >= own.y - 4 && i.y - own.y < 60 && i.x < own.x + 320 && i.x + i.w > own.x - 40).sort((a, b) => a.y - b.y)[0];
        const bare = rule && /^_/.test(rule.text.trim());
        const at = rule ? { x: bare ? rule.x + 4 : rule.x + rule.w * 0.4, y: rule.y, w: bare ? rule.w - 8 : rule.w * 0.6 } : { x: own.x, y: own.y + 12, w: 170 };
        // Lo que haya escrito encima marca hasta dónde puede subir sin taparlo.
        const above = items.filter((i) => i !== rule && i.y > at.y + 6 && i.x < at.x + at.w && i.x + i.w > at.x).map((i) => i.y - 3 - at.y);
        return { page: p, ...at, h: Math.max(22, Math.min(64, ...above)) };
      }
    }
    return null;
  } finally {
    await doc.loadingTask.destroy();
  }
}

export async function pdfInfo(bytes: Uint8Array): Promise<{ pages: number }> {
  return { pages: (await open(bytes)).getPageCount() };
}

const ranges = (list: number[]): string => {
  const out: string[] = [];
  for (let i = 0; i < list.length; ) {
    let j = i;
    while (list[j + 1] === list[j] + 1) j++;
    out.push(j > i + 1 ? `${list[i]} a ${list[j]}` : list.slice(i, j + 1).join(", "));
    i = j + 1;
  }
  return out.join(", ");
};
const plural = (list: number[]) => (list.length === 1 ? `la página ${list[0]}` : `las páginas ${ranges(list)}`);

export async function editPdf(bytes: Uint8Array, job: Extract<PdfJob, { accion: "cambiar" }>, others: Uint8Array[]) {
  let doc = job.imagen ? await fromImage(bytes, job.imagen) : await open(bytes);
  const done: string[] = [];
  let split: Array<{ doc: PDFDocument; name: string }> | null = null;
  const total = () => doc.getPageCount();
  const check = (list: number[] | undefined): number[] => {
    if (!list?.length) return doc.getPageIndices().map((i) => i + 1);
    const wrong = list.find((p) => !Number.isInteger(p) || p < 1 || p > total());
    if (wrong !== undefined) throw new EditError(`la página ${wrong} no existe: el PDF tiene ${total()}`);
    return list;
  };
  /** Un PDF nuevo con esas páginas, en ese orden, con sus campos y enlaces. */
  const pick = async (from: PDFDocument, list: number[]) => {
    const out = await PDFDocument.create();
    for (const p of await out.copyPages(from, list.map((p) => p - 1))) out.addPage(p);
    const title = from.getTitle();
    if (title) out.setTitle(title);
    return out;
  };
  for (const s of job.pasos) {
    if (split) throw new EditError("dividir va al final: después ya son varios archivos");
    if (s.accion === "unir") {
      const other = s.imagen ? await fromImage(others[s.archivo], s.imagen) : await open(others[s.archivo], `«${s.nombre}»`);
      const list = s.paginas?.length ? s.paginas : other.getPageIndices().map((i) => i + 1);
      if (list.some((p) => p < 1 || p > other.getPageCount())) throw new EditError(`«${s.nombre}» tiene ${other.getPageCount()} páginas`);
      if (total() + list.length > MAX_PAGES) throw new EditError(`quedarían más de ${MAX_PAGES} páginas`);
      let at = s.despues === undefined ? total() : Math.max(0, Math.min(total(), s.despues));
      for (const p of await doc.copyPages(other, list.map((p) => p - 1))) doc.insertPage(at++, p);
      done.push(`Se unió «${s.nombre}» (${list.length} ${list.length === 1 ? "página" : "páginas"})`);
    } else if (s.accion === "quitar") {
      const list = [...new Set(check(s.paginas))].sort((a, b) => a - b);
      if (list.length >= total()) throw new EditError("se quedaría sin páginas");
      for (const p of [...list].reverse()) doc.removePage(p - 1);
      done.push(`Se quitó ${plural(list)}`.replace("quitó las", "quitaron las"));
    } else if (s.accion === "dejar") {
      const list = check(s.paginas);
      doc = await pick(doc, list);
      done.push(`Quedó ${plural(list)}`.replace("Quedó las", "Quedaron las"));
    } else if (s.accion === "ordenar") {
      const list = check(s.paginas);
      if (new Set(list).size !== total()) throw new EditError(`di el orden de las ${total()} páginas, cada una una vez`);
      doc = await pick(doc, list);
      done.push(`Nuevo orden: ${list.join(", ")}`);
    } else if (s.accion === "girar") {
      if (s.grados % 90) throw new EditError("se gira de a 90 grados");
      const list = check(s.paginas);
      for (const p of list) {
        const page = doc.getPage(p - 1);
        page.setRotation(degrees((((page.getRotation().angle + s.grados) % 360) + 360) % 360));
      }
      done.push(`Se giró ${list.length === total() ? "todo" : plural(list)} ${s.grados}°`.replace("giró las", "giraron las"));
    } else if (s.accion === "dividir") {
      const n = total();
      const parts = s.partes?.length ? s.partes.map(check) : Array.from({ length: Math.ceil(n / Math.max(1, s.cada ?? 1)) }, (_, i) => Array.from({ length: Math.min(Math.max(1, s.cada ?? 1), n - i * Math.max(1, s.cada ?? 1)) }, (_, k) => i * Math.max(1, s.cada ?? 1) + k + 1));
      if (parts.length > 60) throw new EditError(`saldrían ${parts.length} archivos: di cuántas páginas por archivo para que sean máximo 60`);
      split = [];
      for (const p of parts) split.push({ doc: await pick(doc, p), name: p.length === 1 ? `página ${p[0]}` : `páginas ${p[0]} a ${p[p.length - 1]}` });
      done.push(`Se dividió en ${parts.length} archivos`);
    } else if (s.accion === "poner") {
      const list = check(s.paginas);
      let spot: Spot | null = null;
      if (s.marca.sobre) {
        // Después de guardar, lo que se dibuje en esas mismas páginas se perdería: se sigue sobre el archivo recién guardado.
        const now = await doc.save();
        spot = await locate(now, s.marca.sobre, list);
        if (!spot) throw new EditError(`no se encontró el texto «${s.marca.sobre}» en el PDF (si es escaneado no tiene texto): di la página y el lugar con x, y en cm`);
        doc = await open(now);
      }
      done.push(await stamp(doc, list, s.marca, spot));
    }
  }
  if (split) return { done, files: await Promise.all(split.map(async (x) => ({ bytes: await x.doc.save(), name: x.name, pages: x.doc.getPageCount() }))) };
  return { done, bytes: await doc.save(), pages: total(), size: { unidad: "página", n: total() } };
}

/** Las letras de un PDF estándar son las de Europa occidental: lo que no está se escribe parecido en vez de fallar. */
function safe(font: PDFFont, text: string): string {
  return [...text.replace(/\s+/g, " ")].map((c) => {
    try {
      font.encodeText(c);
      return c;
    } catch {
      const plain = c.normalize("NFKD").replace(/[̀-ͯ]/g, "");
      try {
        font.encodeText(plain);
        return plain;
      } catch {
        return "?";
      }
    }
  }).join("");
}

const CM = 28.3465;
/** Pone algo encima de la página como la ve la persona, aunque la página esté girada por dentro. */
async function stamp(doc: PDFDocument, pages: number[], m: PdfMark, at: Spot | null): Promise<string> {
  const font = await doc.embedFont(m.tipo === "texto" || m.tipo === "numeros" ? StandardFonts.Helvetica : StandardFonts.HelveticaBold);
  const image = m.image ? await (m.image.type === "png" ? doc.embedPng(m.image.bytes) : doc.embedJpg(m.image.bytes)) : null;
  const hex = m.color ?? (m.tipo === "sello" ? "B42318" : m.tipo === "marca_de_agua" ? "8A94A3" : "1B2430");
  const color = rgb(Number.parseInt(hex.slice(0, 2), 16) / 255, Number.parseInt(hex.slice(2, 4), 16) / 255, Number.parseInt(hex.slice(4, 6), 16) / 255);
  const targets = at ? [at.page] : pages;
  targets.forEach((p, i) => {
    const page = doc.getPage(p - 1);
    const turn = ((page.getRotation().angle % 360) + 360) % 360;
    const box = page.getCropBox();
    const view = turn % 180 ? { w: box.height, h: box.width } : { w: box.width, h: box.height };
    /** De un punto de la página como se ve (desde abajo a la izquierda) a sus coordenadas. */
    const real = (x: number, y: number) => (turn === 90 ? { x: box.x + box.width - y, y: box.y + x } : turn === 180 ? { x: box.x + box.width - x, y: box.y + box.height - y } : turn === 270 ? { x: box.x + y, y: box.y + box.height - x } : { x: box.x + x, y: box.y + y });
    const margin = 36;
    const spot = (w: number, h: number) => {
      if (at) return { x: Math.max(0, Math.min(at.x, view.w - w)), y: at.y + 1 };
      const where = m.lugar ?? (m.tipo === "numeros" ? "abajo" : m.tipo === "sello" ? "arriba derecha" : m.tipo === "imagen" ? "abajo derecha" : "arriba");
      const x = m.x !== undefined ? m.x * CM : /izquierda/.test(where) ? margin : /derecha/.test(where) ? view.w - margin - w : (view.w - w) / 2;
      const y = m.y !== undefined ? view.h - m.y * CM - h : /arriba/.test(where) ? view.h - margin - h : /abajo/.test(where) ? margin - (m.tipo === "numeros" ? 12 : 0) : (view.h - h) / 2;
      return { x: Math.max(0, Math.min(x, view.w - w)), y: Math.max(0, Math.min(y, view.h - h)) };
    };
    if (image && m.image) {
      const ratio = m.image.width / m.image.height;
      const w = m.ancho ? Math.min(view.w, m.ancho * CM) : at ? Math.min(at.w, at.h * ratio) : 5 * CM;
      const h = w / ratio;
      const to = spot(w, h);
      page.drawImage(image, { ...real(to.x, to.y), width: w, height: h, rotate: degrees(turn) });
      return;
    }
    if (m.tipo === "marca_de_agua") {
      const text = safe(font, m.texto ?? "");
      const diagonal = Math.hypot(view.w, view.h);
      const size = Math.min(m.tamano ?? 96, (diagonal * 0.62) / Math.max(0.1, font.widthOfTextAtSize(text, 1)));
      const angle = Math.atan2(view.h, view.w);
      const w = font.widthOfTextAtSize(text, size);
      const to = { x: view.w / 2 - (Math.cos(angle) * w) / 2 + (Math.sin(angle) * size) / 3, y: view.h / 2 - (Math.sin(angle) * w) / 2 - (Math.cos(angle) * size) / 3 };
      page.drawText(text, { ...real(to.x, to.y), size, font, color, opacity: 0.22, rotate: degrees(turn + (angle * 180) / Math.PI) });
      return;
    }
    const text = safe(font, m.tipo === "numeros" ? (m.texto ?? "{n} de {total}").replace("{n}", String(i + 1)).replace("{total}", String(targets.length)) : (m.texto ?? ""));
    const size = m.tamano ?? (m.tipo === "sello" ? 16 : m.tipo === "numeros" ? 9 : 11);
    const room = (m.ancho ?? view.w / CM) * CM;
    const lines = wrap(font, text, size, Math.min(room, view.w - margin * 2));
    const w = Math.max(...lines.map((l) => font.widthOfTextAtSize(l, size)));
    const pad = m.tipo === "sello" ? 8 : 0;
    const h = lines.length * size * 1.25 + pad * 2;
    const to = spot(w + pad * 2, h);
    if (m.tipo === "sello") frame(page, real(to.x, to.y), w + pad * 2, h, color, turn);
    lines.forEach((l, k) => page.drawText(l, { ...real(to.x + pad, to.y + h - pad - (k + 1) * size * 1.25 + size * 0.32), size, font, color, rotate: degrees(turn) }));
  });
  const what = m.tipo === "imagen" ? `«${m.image?.name ?? "imagen"}»` : m.tipo === "numeros" ? "los números de página" : `${{ texto: "el texto", sello: "el sello", marca_de_agua: "la marca de agua" }[m.tipo]} «${(m.texto ?? "").slice(0, 40)}»`;
  return `Se puso ${what} en ${!at && targets.length === doc.getPageCount() ? "todas las páginas" : plural(targets)}`;
}
const frame = (page: PDFPage, at: { x: number; y: number }, w: number, h: number, color: ReturnType<typeof rgb>, turn: number) => page.drawRectangle({ ...at, width: w, height: h, borderColor: color, borderWidth: 1.5, rotate: degrees(turn) });
function wrap(font: PDFFont, text: string, size: number, room: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (line && font.widthOfTextAtSize(next, size) > room) (out.push(line), (line = word));
    else line = next;
  }
  return [...out, line];
}
