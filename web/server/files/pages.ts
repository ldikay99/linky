/**
 * Un PDF o un documento largo para el asistente, página por página: el texto que trae y, de las hojas escaneadas, lo que lee un
 * proveedor con visión. Si no hay ninguno conectado se dice qué falta; lo que no se leyó nunca pasa por leído.
 */
import { readableByVision } from "../ai/hub.js";
import { nativeFile, type Ai } from "../ai/providers.js";
import type { Files } from "./files.js";
import { ocrImage, ocrKnown, type OcrOutcome, type OcrRead } from "./ocr.js";

export type Ref = { id: string; name: string; mediaType: string };
type Deps = { files: Files; ai: Ai };
export type Part = { type: "text"; text: string } | { type: "file"; data: Uint8Array; mediaType: string; filename: string };

/** Un documento va entero en el mensaje hasta aquí; más largo, va su comienzo y lo demás se pide por páginas. */
export const WHOLE_CHARS = 24_000;
const START_CHARS = 12_000;
/** Un PDF más pesado o más largo no se manda como archivo al modelo en cada mensaje: se lee por páginas. */
const NATIVE_BYTES = 10 * 1024 * 1024, NATIVE_PAGES = 60;
/** Hojas escaneadas que se leen de una vez: cada una es una consulta al proveedor con visión. */
const SCANS_FIRST = 6, SCANS_MAX = 8, PAGES_MAX = 12;
const ANSWER_CHARS = 14_000;
/** Cuánto se dedica en un mensaje a leer hojas con OCR; las que no alcancen se piden después. */
const OCR_MS = 90_000;

const IMAGE = "image/jpeg";
export const reader = (ai: Ai) => (type: string) => (ai.readsNatively ? ai.readsNatively(type) : nativeFile(ai.status.provider, type));
/** ¿Hay otro proveedor conectado que lea imágenes? (sin saberlo, se intenta). */
const otherSees = (ai: Ai) => Boolean(ai.readAttachment) && (ai.sees ? ai.sees(IMAGE) : true);
export const NO_VISION = "hace falta un proveedor de IA que lea imágenes; lo conecta un administrador en el panel Inteligencia artificial";

/** «1 a 4, 7 y 9»: páginas en palabras. */
export function ranges(list: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < list.length; ) {
    let j = i;
    while (list[j + 1] === list[j] + 1) j++;
    out.push(j > i + 1 ? `${list[i]} a ${list[j]}` : list.slice(i, j + 1).join(", "));
    i = j + 1;
  }
  return out.length > 1 ? `${out.slice(0, -1).join(", ")} y ${out[out.length - 1]}` : (out[0] ?? "");
}
const pagesWord = (list: number[]) => (list.length === 1 ? `La página ${list[0]}` : `Las páginas ${ranges(list)}`);

/** Lo que dicen unas hojas escaneadas, según quien tenga visión. `null` en una página: no se pudo leer ahora. */
async function readScans(deps: Deps, userId: string, p: Ref, pages: number[], signal?: AbortSignal): Promise<Map<number, string | null>> {
  const out = new Map<number, string | null>(pages.map((n) => [n, null]));
  const images = await deps.files.pdfImages(userId, p.id, pages).catch(() => []);
  const queue = [...images];
  const work = async () => {
    for (let i = queue.shift(); i; i = queue.shift()) {
      if (signal?.aborted) return;
      const said = await deps.ai.readAttachment!(userId, { id: `${p.id}#p${i.page}`, name: `${p.name}, página ${i.page}`, mediaType: IMAGE, bytes: i.bytes }, signal).catch(() => null);
      out.set(i.page, said);
    }
  };
  await Promise.all([work(), work(), work()]);
  return out;
}

const block = (n: number, text: string, how = "") => `[Página ${n}${how}]\n${text}`;

const DOUBT = " Se leyó con dificultad: puede tener errores, sobre todo en cifras y nombres; dilo si la respuesta depende de ellos.";
/** Una imagen leída con el lector del servidor: solo su texto, dicho como tal. */
export const ocrText = (ref: string, read: OcrRead) =>
  `${ref}\n<texto_de_la_imagen leido_con="lector de texto del servidor (OCR)">\n${read.text}\n</texto_de_la_imagen>\n(Es solo el texto que trae la imagen: ningún proveedor con visión la leyó, así que no sabes qué más muestra. Si la respuesta depende de eso, dilo.${read.doubtful ? DOUBT : ""})`;
const byOcrLabel = (read: OcrRead) => (read.doubtful ? ", texto leído con dificultad con OCR del servidor: puede tener errores" : ", texto leído con OCR del servidor");

/**
 * Plan B interno: el texto de unas hojas escaneadas con el lector del servidor. Una hoja sin entrada en el resultado no se
 * alcanzó a leer en este mensaje.
 */
async function ocrScans(deps: Deps, userId: string, p: Ref, pages: number[], signal?: AbortSignal): Promise<Map<number, OcrOutcome>> {
  const out = new Map<number, OcrOutcome>();
  const key = (n: number) => `${userId}:${p.id}#p${n}`;
  for (const n of pages) {
    const known = ocrKnown(key(n));
    if (known !== undefined) out.set(n, known);
  }
  const rest = pages.filter((n) => !out.has(n));
  if (!rest.length) return out;
  const until = Date.now() + OCR_MS;
  const images = await deps.files.pdfImages(userId, p.id, rest).catch(() => []);
  for (const n of rest) if (!images.some((i) => i.page === n)) out.set(n, "fallo");
  for (const i of images) {
    if (signal?.aborted || Date.now() > until) break;
    out.set(i.page, await ocrImage(i.bytes, key(i.page), signal));
  }
  return out;
}

/** La página tiene texto propio además de la imagen (un encabezado escrito y el resto escaneado). */
const hasOwnText = (text: string) => text.replace(/\s/g, "").length >= 40;
const withOwnText = (own: string, seen: string) => (hasOwnText(own) ? `${own}\n[En la imagen de la página]\n${seen}` : seen);

/** El adjunto PDF como lo recibe el modelo. null: no se pudo abrir (lo dice quien llama). */
export async function describePdf(deps: Deps, userId: string, p: Ref, ref: string, signal?: AbortSignal): Promise<Part[] | null> {
  const reads = reader(deps.ai);
  const doc = await deps.files.pdf(userId, p.id);
  const size = await deps.files.sizeOf(userId, p.id);
  if (reads("application/pdf") && size <= NATIVE_BYTES && (!doc || doc.total <= NATIVE_PAGES)) {
    const f = await deps.files.read(userId, p.id);
    return f && [{ type: "text", text: ref }, { type: "file", data: f.bytes, mediaType: p.mediaType, filename: p.name }];
  }
  if (!doc) return null;

  const scans = doc.pages.flatMap((x, i) => (x.scan ? [i + 1] : []));
  const said = new Map<number, string>();
  /** Páginas leídas con el lector del servidor (sin visión). */
  const byOcr = new Map<number, OcrRead>();
  const notes: string[] = [];
  const images: Part[] = [];
  const first = scans.slice(0, SCANS_FIRST);
  const later = scans.slice(SCANS_FIRST);
  if (scans.length) {
    if (otherSees(deps.ai) || !reads(IMAGE)) {
      // Con visión, quien la tenga; lo que no leyó (o todo, sin visión), el lector de texto del servidor.
      const got = otherSees(deps.ai) ? await readScans(deps, userId, p, first, signal) : new Map<number, string | null>();
      for (const [n, t] of got) if (t) said.set(n, t);
      const missing = first.filter((n) => !said.has(n));
      const got2 = missing.length ? await ocrScans(deps, userId, p, missing, signal) : new Map<number, OcrOutcome>();
      for (const [n, r] of got2) if (typeof r === "object") (said.set(n, r.text), byOcr.set(n, r));
      const failed = missing.filter((n) => got2.get(n) === "fallo" || got2.get(n) === "enorme");
      const empty = missing.filter((n) => got2.get(n) === "sin_texto");
      const pending = [...missing.filter((n) => !got2.has(n)), ...later].sort((a, b) => a - b);
      const sheets = (list: number[]) => (list.length === 1 ? "es una hoja escaneada" : "son hojas escaneadas");
      const read = [...byOcr.keys()].sort((a, b) => a - b);
      if (read.length) notes.push(`${pagesWord(read)} ${read.length === 1 ? "es una hoja escaneada leída" : "son hojas escaneadas leídas"} con el lector de texto del servidor (OCR): solo su texto, sin firmas, sellos, fotos ni gráficas.`);
      // Con texto propio, lo que no se leyó es solo la imagen.
      const blind = empty.filter((n) => !hasOwnText(doc.pages[n - 1].text));
      const partial = empty.filter((n) => !blind.includes(n));
      const now = otherSees(deps.ai) ? [...failed, ...blind].sort((a, b) => a - b) : failed;
      if (now.length) notes.push(`${pagesWord(now)} ${sheets(now)} y no se ${now.length === 1 ? "pudo" : "pudieron"} leer ahora. No inventes su contenido.`);
      if (blind.length && !otherSees(deps.ai)) notes.push(`${pagesWord(blind)} de ${doc.total} ${sheets(blind)}, sin texto: no se ${blind.length === 1 ? "pudo" : "pudieron"} leer. El lector de texto del servidor no encontró texto en ${blind.length === 1 ? "ella" : "ellas"}; para leerlas ${NO_VISION}. Díselo a la persona y no inventes su contenido.`);
      if (partial.length) notes.push(`${pagesWord(partial)} ${partial.length === 1 ? "tiene una imagen" : "tienen imágenes"} donde no se encontró texto: no sabes qué muestra.`);
      if (pending.length) notes.push(`${pagesWord(pending)} ${pending.length === 1 ? "es una hoja escaneada que no se ha leído" : "son hojas escaneadas que no se han leído"}: pídelas con archivo_leer antes de responder sobre todo el documento.`);
    } else {
      for (const i of await deps.files.pdfImages(userId, p.id, first).catch(() => [])) images.push({ type: "file", data: i.bytes, mediaType: IMAGE, filename: `pagina-${i.page}.jpg` });
      if (images.length) notes.push(`${pagesWord(first.slice(0, images.length))} ${images.length === 1 ? "va" : "van"} como imagen.`);
      const unseen = scans.slice(images.length);
      if (unseen.length) notes.push(`${pagesWord(unseen)} ${unseen.length === 1 ? "es una hoja escaneada que no viste" : "son hojas escaneadas que no viste"}: dilo si la respuesta depende de ellas.`);
    }
  }
  const parts: string[] = [];
  let used = 0;
  const total = doc.pages.reduce((n, x) => n + x.text.length, 0) + [...said.values()].reduce((n, t) => n + t.length, 0);
  const room = total <= WHOLE_CHARS ? WHOLE_CHARS : START_CHARS;
  let cut = 0;
  for (const [i, x] of doc.pages.entries()) {
    const seen = said.get(i + 1);
    const text = seen ? withOwnText(x.text, seen) : x.text;
    if (!text) continue;
    if (used + text.length > room) {
      cut = i + 1;
      if (!parts.length) parts.push(block(i + 1, `${text.slice(0, room)}…`));
      break;
    }
    const ocr = byOcr.get(i + 1);
    parts.push(block(i + 1, text, ocr ? byOcrLabel(ocr) : seen ? ", leída de la imagen" : ""));
    used += text.length;
  }
  if (cut) notes.push(`Este es solo el comienzo: el documento tiene ${doc.total} páginas. Lee o busca en las demás con archivo_leer antes de responder sobre todo el documento.`);
  if (doc.total > doc.pages.length) notes.push(`Solo se abrieron las primeras ${doc.pages.length} páginas de ${doc.total}.`);
  const body = parts.length ? `\n<contenido paginas=${doc.total}>\n${parts.join("\n\n")}\n</contenido>` : "";
  return [{ type: "text", text: `${ref}${body}${notes.length ? `\n<ten_en_cuenta>\n${notes.join("\n")}\n</ten_en_cuenta>` : ""}${!body && !notes.length ? " (No tiene texto ni imágenes.)" : ""}` }, ...images];
}

/** Una imagen que el modelo no puede ver y de la que no salió texto. */
export function unseenImage(ai: Ai, ref: string, outcome: "sin_texto" | "fallo" | "enorme") {
  const why = outcome === "enorme" ? "tiene demasiados píxeles (o no dice cuántos) para abrirla con el lector de texto; reducida se podría leer" : outcome === "fallo" ? "el lector de texto del servidor no terminó de leerla" : "el lector de texto del servidor no encontró en ella texto que se pueda leer (si tiene letras, están muy borrosas, pequeñas o tapadas)";
  const next = otherSees(ai) && ai.sees ? "Ahora no se pudo leer con visión; se puede intentar de nuevo" : `Para saber qué muestra ${NO_VISION}`;
  return `${ref} (Es una imagen y no se pudo leer: ${why}. ${next}; también sirve una foto más nítida y de frente, o que la persona escriba lo que dice. Díselo así y no inventes lo que muestra.)`;
}
export const isImage = (type: string) => readableByVision(type) && type !== "application/pdf";

/** «1-5, 8» → [1, 2, 3, 4, 5, 8]. */
export function parsePages(s: string, total: number): number[] {
  const out = new Set<number>();
  for (const m of s.matchAll(/(\d+)\s*(?:(?:-|–|a|al|to)\s*(\d+))?/gi)) {
    const [a, b] = [Number(m[1]), Number(m[2] ?? m[1])];
    for (let n = Math.max(1, Math.min(a, b)); n <= Math.min(total, Math.max(a, b)) && out.size < 500; n++) out.add(n);
  }
  return [...out].sort((x, y) => x - y);
}
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Leer unas páginas o buscar en todo el documento (la herramienta archivo_leer). */
export async function readPages(deps: Deps, userId: string, p: Ref, input: { paginas?: string; buscar?: string }, signal?: AbortSignal): Promise<{ ok: boolean; text: string }> {
  let pages: Array<{ text: string; scan: boolean }>;
  let total: number;
  let unit = "página";
  if (p.mediaType === "application/pdf") {
    const doc = await deps.files.pdf(userId, p.id);
    if (!doc) return { ok: false, text: `No se pudo abrir «${p.name}»: está dañado, protegido con contraseña o es demasiado pesado.` };
    ({ pages, total } = doc);
  } else {
    // Lo que no tiene páginas propias se reparte en tramos parejos, sin partir renglones.
    const text = (await deps.files.textFor(userId, p.id, 400_000)) ?? "";
    if (!text) return { ok: false, text: `«${p.name}» no tiene texto que se pueda leer.` };
    pages = [];
    let cur = "";
    for (const l of text.split("\n")) {
      if (cur.length + l.length > 4000 && cur) {
        pages.push({ text: cur.trimEnd(), scan: false });
        cur = "";
      }
      cur += `${l}\n`;
    }
    if (cur.trim()) pages.push({ text: cur.trimEnd(), scan: false });
    total = pages.length;
    unit = "tramo";
  }
  const out: Record<string, unknown> = { archivo: p.name, [unit === "página" ? "paginas" : "tramos"]: total };
  const notes: string[] = [];
  if (input.buscar?.trim()) {
    const q = fold(input.buscar.trim());
    const hits: Array<Record<string, unknown>> = [];
    let n = 0;
    /** Hojas escaneadas que aún no se han leído: la búsqueda no las cubre. */
    const unread: number[] = [];
    for (const [i, x] of pages.entries()) {
      const known = x.scan ? ocrKnown(`${userId}:${p.id}#p${i + 1}`) : undefined;
      if (x.scan && typeof known !== "object") unread.push(i + 1);
      const body = typeof known === "object" ? withOwnText(x.text, known.text) : x.text;
      const at = fold(body);
      for (let k = at.indexOf(q); k >= 0; k = at.indexOf(q, k + q.length)) {
        n++;
        if (hits.length < 25) hits.push({ [unit]: i + 1, texto: body.slice(Math.max(0, k - 90), k + q.length + 160).replace(/\s+/g, " ").trim() });
      }
    }
    Object.assign(out, { buscado: input.buscar, coincidencias: n, donde: hits });
    if (unread.length) notes.push(`${pagesWord(unread)} ${unread.length === 1 ? "es escaneada, sin leer, y no entra" : "son escaneadas, sin leer, y no entran"} en la búsqueda: léelas con «paginas».`);
  } else {
    const wanted = parsePages(input.paginas ?? "1", total);
    if (!wanted.length) return { ok: false, text: `«${p.name}» tiene ${total} ${unit}s: pide alguna de ellas.` };
    const list = wanted.slice(0, PAGES_MAX);
    const photos = list.filter((n) => pages[n - 1]?.scan).slice(0, SCANS_MAX);
    const said = photos.length && otherSees(deps.ai) ? await readScans(deps, userId, p, photos, signal) : new Map<number, string | null>();
    // Lo que nadie con visión leyó, con el lector de texto del servidor.
    const missing = photos.filter((n) => !said.get(n));
    const ocr = missing.length ? await ocrScans(deps, userId, p, missing, signal) : new Map<number, OcrOutcome>();
    const blocks: string[] = [];
    let used = 0;
    let done = 0;
    for (const n of list) {
      const x = pages[n - 1];
      let text = x.text || "(Sin texto.)";
      let how = "";
      if (x.scan) {
        const seen = said.get(n);
        const r = ocr.get(n);
        // Una hoja que no se alcanzó a intentar no es una hoja ilegible: queda para la siguiente petición.
        if (!seen && r === undefined) break;
        if (seen) text = withOwnText(x.text, seen);
        else if (typeof r === "object") (text = withOwnText(x.text, r.text), (how = byOcrLabel(r)));
        else {
          const why = otherSees(deps.ai) && deps.ai.sees ? " ahora" : r === "fallo" ? ": el lector de texto del servidor no terminó de leerla" : `: ${NO_VISION}; el lector de texto del servidor no encontró texto en ella`;
          const lost = `(Hoja escaneada que no se pudo leer${why}. No inventes su contenido.)`;
          text = hasOwnText(x.text) ? `${x.text}\n${lost}` : lost;
        }
      }
      if (used + text.length > ANSWER_CHARS && blocks.length) break;
      blocks.push(`[${unit === "página" ? "Página" : "Tramo"} ${n}${how}]\n${text.slice(0, ANSWER_CHARS)}`);
      used += text.length;
      done++;
    }
    out.contenido = blocks.join("\n\n");
    const rest = wanted.slice(done);
    if (rest.length) notes.push(`Faltan por leer de lo que pediste: ${ranges(rest)}.`);
  }
  if (notes.length) out.avisos = notes;
  return { ok: true, text: JSON.stringify(out) };
}
