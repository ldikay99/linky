/**
 * PDF por páginas, para el asistente: el texto que trae cada una y, de las que son una foto (escaneadas), su imagen para quien
 * tenga visión. Lo lee pdf.js, el mismo del visor, sin ejecutar nada del archivo ni pedir nada afuera.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { Rejected } from "./types.ts";

export type PdfPage = { text: string; /** Su contenido está (también) en la imagen de la página: hay que leerla como foto. */ scan: boolean };
export type PdfRead = { pages: PdfPage[]; total: number };
export type PdfImage = { page: number; bytes: Uint8Array };

const MAX_PAGES = 1500;
const MAX_CHARS = 4_000_000;
/** Lado largo de la imagen de una página: se lee la letra pequeña sin gastar de más. */
const SIDE = 1700;

type Item = { str?: string; hasEOL?: boolean; transform?: number[]; height?: number };
type Canvas = { width: number; height: number; getContext(k: "2d"): unknown; toBuffer(type: "image/jpeg", quality?: number): Uint8Array };

async function open(bytes: Uint8Array) {
  const require = createRequire(import.meta.url);
  const root = path.dirname(require.resolve("pdfjs-dist/package.json"));
  // pdf.js lee estos recursos del disco y exige que la ruta termine en «/».
  const dir = (d: string) => `${path.join(root, d).replaceAll("\\", "/")}/`;
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  try {
    const task = pdfjs.getDocument({ data: bytes.slice(), enableXfa: false, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0, stopAtErrors: false, cMapUrl: dir("cmaps"), cMapPacked: true, standardFontDataUrl: dir("standard_fonts"), wasmUrl: dir("wasm") } as never);
    return { doc: await task.promise, ops: pdfjs.OPS as Record<string, number>, require };
  } catch (e) {
    throw new Rejected((e as Error)?.name === "PasswordException" ? "unsupported" : "damaged", (e as Error)?.message);
  }
}

/** El texto de una página, con sus renglones: los tramos que saltan de altura van en otra línea. */
function lines(items: Item[]): string {
  let out = "";
  let y: number | null = null;
  for (const it of items) {
    if (it.str === undefined) continue;
    const at = it.transform?.[5] ?? 0;
    if (y !== null && Math.abs(at - y) > (it.height || 8) * 0.6 && !out.endsWith("\n")) out += "\n";
    out += it.str;
    if (it.hasEOL && !out.endsWith("\n")) out += "\n";
    if (it.str.trim()) y = at;
  }
  return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Con menos letras que esto, se mira qué más trae la página. */
const FEW_LETTERS = 600;

/** Cuántas imágenes pinta una página, qué parte de la hoja cubren y cuántos trazos dibuja. */
function drawing(list: { fnArray: number[]; argsArray: unknown[] }, ops: Record<string, number>, area: number) {
  const pictures = new Set([ops.paintImageXObject, ops.paintInlineImageXObject, ops.paintImageMaskXObject, ops.paintImageXObjectRepeat]);
  // Solo importa el área: el determinante de la matriz vigente (una imagen ocupa el cuadro unidad).
  const det = (m: ArrayLike<number> | null | undefined) => (m ? Math.abs(m[0] * m[3] - m[1] * m[2]) : 1);
  const stack: number[] = [];
  let scale = 1, images = 0, paths = 0, covered = 0;
  for (const [i, f] of list.fnArray.entries()) {
    const args = list.argsArray[i] as unknown[] | null;
    if (f === ops.save) stack.push(scale);
    else if (f === ops.restore || f === ops.paintFormXObjectEnd) scale = stack.pop() ?? 1;
    else if (f === ops.transform) scale *= det(args as number[] | null);
    else if (f === ops.paintFormXObjectBegin) (stack.push(scale), (scale *= det(args?.[0] as number[] | null)));
    else if (f === ops.constructPath) paths++;
    else if (pictures.has(f)) (images++, (covered += scale / area));
  }
  return { images, paths, covered };
}

export async function readPdf(bytes: Uint8Array): Promise<PdfRead> {
  const { doc, ops } = await open(bytes);
  const pages: PdfPage[] = [];
  let chars = 0;
  for (let n = 1; n <= Math.min(doc.numPages, MAX_PAGES) && chars < MAX_CHARS; n++) {
    const page = await doc.getPage(n);
    const text = lines((await page.getTextContent()).items as Item[]);
    chars += text.length;
    let scan = false;
    const letters = text.replace(/\s/g, "").length;
    if (letters < FEW_LETTERS) {
      const [x0, y0, x1, y1] = page.view;
      const drawn = drawing(await page.getOperatorList(), ops, Math.abs((x1 - x0) * (y1 - y0)) || 1);
      // Unas pocas letras sueltas (un sello, el número de la hoja) no son el contenido de la página. Con algo más de texto
      // (un encabezado, el pie de una firma) pero media hoja en imagen, lo demás está en la imagen. Sin nada de texto pero
      // con muchos trazos, las letras vienen dibujadas.
      scan = letters < 40 ? drawn.images > 0 || (!letters && drawn.paths >= 60) : drawn.covered >= 0.5;
    }
    pages.push({ text, scan });
    page.cleanup();
  }
  return { pages, total: doc.numPages };
}

/** Unas páginas como JPEG. Vacío si este servidor no puede dibujarlas. */
export async function drawPdf(bytes: Uint8Array, wanted: number[]): Promise<PdfImage[]> {
  const { doc, require } = await open(bytes);
  let make: (w: number, h: number) => Canvas;
  try {
    ({ createCanvas: make } = require("@napi-rs/canvas") as { createCanvas: typeof make });
  } catch {
    return [];
  }
  const out: PdfImage[] = [];
  for (const n of wanted) {
    if (n < 1 || n > doc.numPages) continue;
    const page = await doc.getPage(n);
    const one = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(4, SIDE / Math.max(one.width, one.height)) });
    const canvas = make(Math.max(1, Math.round(viewport.width)), Math.max(1, Math.round(viewport.height)));
    await page.render({ canvas: canvas as never, canvasContext: canvas.getContext("2d") as never, viewport, background: "#FFFFFF" }).promise;
    const jpeg = canvas.toBuffer("image/jpeg", 82);
    out.push({ page: n, bytes: new Uint8Array(jpeg) });
    page.cleanup();
  }
  return out;
}
