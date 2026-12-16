/**
 * Cuántas páginas ocupa un documento de Word. Un .docx no guarda sus páginas: las arma Word al abrirlo. Aquí se sigue la misma
 * cuenta (los mismos tamaños, espacios y anchos de letra que escribe word.ts) para decirle a la persona un número que coincide con
 * el que verá, y para saber cuánto compactar si pidió un máximo.
 */
import { fitDiagram } from "../../shared/diagram/index.js";
import { SIGN, formatValue, imageBox, parseInline, type BlockIR, type DocIR, type TableIR } from "../../shared/documents.js";
import { chartBox, columnShares, figureRoom, pageOf, signRows, tableSize } from "./layout.js";

/** Anchos de avance de Calibri (milésimas) del 32 al 126 y del 160 al 255, normal y negrita. */
const REG = "226 326 401 498 507 715 682 221 303 303 498 498 250 306 252 386 507 507 507 507 507 507 507 507 507 507 268 268 498 498 498 463 894 579 544 533 615 488 459 631 623 252 319 520 420 855 646 662 517 673 543 459 487 642 567 890 519 487 468 307 386 307 498 498 291 479 525 423 525 498 305 471 525 229 239 455 229 799 525 527 525 525 349 391 335 525 452 715 433 453 395 314 460 314 498 226 326 498 507 498 507 498 498 393 834 402 512 498 306 507 394 339 498 336 334 292 550 586 252 307 246 422 512 636 671 675 463 579 579 579 579 579 579 763 533 488 488 488 488 252 252 252 252 625 646 662 662 662 662 662 498 664 642 642 642 642 487 517 527 479 479 479 479 479 479 773 423 498 498 498 498 229 229 229 229 525 525 527 527 527 527 527 498 529 525 525 525 525 453 525 453".split(" ").map(Number);
const BOLD = "226 326 438 498 507 729 705 233 312 312 498 498 258 306 267 430 507 507 507 507 507 507 507 507 507 507 276 276 498 498 498 463 898 606 561 529 630 488 459 637 631 267 331 547 423 874 659 676 532 686 563 473 495 653 591 906 551 520 478 325 430 325 498 498 300 494 537 418 537 503 316 474 537 246 255 480 246 813 537 538 537 537 355 399 347 537 473 745 459 474 397 344 475 344 498 226 326 498 507 498 507 498 498 415 834 416 539 498 306 507 390 342 498 338 336 301 563 598 268 303 252 435 539 658 691 702 463 606 606 606 606 606 606 775 529 488 488 488 488 267 267 267 267 639 659 676 676 676 676 676 498 681 653 653 653 653 520 532 555 494 494 494 494 494 494 775 418 503 503 503 503 246 246 246 246 537 537 538 538 538 538 538 498 544 537 537 537 537 474 537 474".split(" ").map(Number);
const at = (cp: number) => (cp >= 32 && cp <= 126 ? cp - 32 : cp >= 160 && cp <= 255 ? cp - 160 + 95 : -1);
/** Ancho relativo de otras letras frente a Calibri. */
const FACE: Record<string, number> = { Arial: 1.09, Verdana: 1.27, Georgia: 1.1, "Times New Roman": 0.97, Cambria: 1.06, "Segoe UI": 1.1, "Courier New": 1.2 };
/** Alto de línea de cada letra (veces su tamaño). */
const LINE: Record<string, number> = { Calibri: 1.2207, Arial: 1.1499, Verdana: 1.2153, Georgia: 1.1363, "Times New Roman": 1.1499, Cambria: 1.1724, "Segoe UI": 1.3301, "Courier New": 1.1328 };

type Word = { w: number; space: boolean; br?: boolean };

export function wordPages(doc: DocIR, k = 1): number {
  const page = pageOf(doc);
  const room = page.h - page.top - page.bottom;
  const face = FACE[doc.tema.font] ?? 1;
  const lineOf = LINE[doc.tema.font] ?? 1.2;
  const sp = (twips: number) => Math.round(twips * k ** 1.6) / 20;
  const pt = (halfPoints: number) => Math.round(halfPoints * k) / 2;
  const leading = (k < 0.95 ? 259 : 288) / 240;

  const width = (s: string, size: number, bold: boolean) => {
    let n = 0;
    for (const ch of s) {
      const i = at(ch.codePointAt(0)!);
      n += i < 0 ? 520 : (bold ? BOLD : REG)[i];
    }
    return (n / 1000) * size * face;
  };
  const lines = (text: string, size: number, max: number, bold = false): number => {
    const words: Word[] = parseInline(text).flatMap((r) =>
      r.t
        .split(/(\n| +)/)
        .filter(Boolean)
        .map((t) => (t === "\n" ? { w: 0, space: true, br: true } : { w: width(t, size, bold || !!r.b), space: /^ +$/.test(t) })),
    );
    let n = 1;
    let x = 0;
    for (const w of words) {
      if (w.br) {
        n++;
        x = 0;
      } else if (w.space) x += w.w;
      else if (x + w.w > max + 0.01 && x > 0) {
        n++;
        x = w.w;
        while (x > max) (n++, (x -= max));
      } else x += w.w;
    }
    return n;
  };

  // ---- cursor de páginas
  let pages = 1;
  let y = 0;
  let after = 0;
  /** La página empieza por un salto pedido: ahí sí cuenta el espacio que trae el párrafo. */
  let forced = false;
  const jump = (hard = false) => {
    pages++;
    beside = null;
    y = 0;
    after = 0;
    forced = hard;
  };
  /** Una imagen con el texto al lado: hasta su pie, los renglones son más angostos. */
  let beside: { take: number; bottom: number } | null = null;
  /** Un párrafo: espacio antes (no al comienzo de la página), sus líneas (de a dos como mínimo) y lo que va pegado a él. */
  const para = (n: number, lh: number, before: number, next: number, o: { whole?: boolean; keep?: number } = {}) => {
    const gap = y === 0 ? (forced ? before : 0) : Math.max(after, before);
    forced = false;
    const h = n * lh;
    y += gap;
    if (o.whole || o.keep || n <= 3) {
      if (y + h + (o.keep ?? 0) > room + 0.5 && y > 0) jump();
      y += h;
    } else
      for (let i = 0; i < n; i++) {
        if (y + lh > room + 0.5) jump();
        y += lh;
      }
    after = next;
  };
  const line = (size: number, mult = 1) => size * lineOf * mult;
  const body = pt(22);

  const rowsOf = (t: TableIR) => {
    const size = pt(tableSize(t) * 2);
    const pad = Math.round(55 * k ** 1.6) / 20;
    const side = tableSize(t) < 9 ? 3 : 5;
    const shares = columnShares(t, doc.idioma, page.textW);
    const height = (texts: string[], bold: boolean) => Math.max(...texts.map((x, j) => lines(x, size, shares[j] * page.textW - side * 2, bold))) * line(size, 252 / 240) + pad * 2 + 0.5;
    return { head: height(t.columnas.map((c) => c.titulo), true), rows: t.filas.map((r, i) => height(t.columnas.map((c, j) => formatValue(r[j] ?? null, c.formato, c.decimales, doc.idioma)), t.totales && i === t.filas.length - 1)) };
  };
  const captionH = (text?: string) => (text ? lines(text, pt(21), page.textW, true) * line(pt(21)) + sp(240) + sp(100) : 0);
  /** Alto de lo que un título lleva pegado: Word no lo deja solo al pie de la página. */
  const attached = ([b, ...rest]: BlockIR[]): number => {
    if (!b) return 0;
    if (b.tipo === "grafica") return captionH(b.titulo) + chartBox(b, page, k).h;
    if (b.tipo === "diagrama") return captionH(b.titulo) + fitDiagram(b, figureRoom(page), { theme: doc.tema, lang: doc.idioma }).h;
    if (b.tipo === "imagen") return b.alrededor ? 30 : imageBox(b, page.textW, figureRoom(page).h).h + sp(120);
    if (b.tipo === "tabla") {
      const t = rowsOf(b);
      return captionH(b.titulo) + t.head + (b.filas.length <= 14 ? t.rows.reduce((n, h) => n + h, 0) : (t.rows[0] ?? 0) + (t.rows[1] ?? 0));
    }
    if (b.tipo === "subtitulo") return sp(280) + lines(b.texto, pt(26), page.textW, true) * line(pt(26)) + sp(100) + attached(rest);
    return line(body, leading) * 2;
  };

  const block = (b: BlockIR, next: BlockIR[]) => {
    switch (b.tipo) {
      case "parrafo": {
        const boxed = b.estilo !== "normal";
        // Al lado de una imagen, la parte de arriba del párrafo va más angosta.
        const near = beside && y < beside.bottom ? beside : null;
        const full = lines(b.texto, body, page.textW - (boxed ? 15 : 0));
        const tight = near ? lines(b.texto, body, page.textW - near.take) : full;
        const part = near ? Math.min(1, Math.max(0, near.bottom - y) / (tight * line(body, leading))) : 0;
        para(Math.round(full + (tight - full) * part), line(body, leading), boxed ? sp(160) : 0, boxed ? sp(160) : sp(120), { whole: boxed });
        break;
      }
      case "subtitulo":
        para(lines(b.texto, pt(26), page.textW, true), line(pt(26)), sp(280), sp(100), { keep: attached(next) });
        break;
      case "lista":
        b.items.forEach((it, i) => {
          if (i) after = 0;
          para(lines(it, body, page.textW - 36), line(body, leading), 0, sp(60));
        });
        break;
      case "tabla": {
        const t = rowsOf(b);
        if (b.titulo) para(lines(b.titulo, pt(21), page.textW, true), line(pt(21)), sp(240), sp(100), { keep: attached([{ ...b, titulo: undefined }]) });
        y += y === 0 ? 0 : after;
        after = 0;
        const all = t.head + t.rows.reduce((n, h) => n + h, 0);
        if (b.filas.length <= 14 && all <= room && y + all > room) jump();
        y += t.head;
        for (const h of t.rows) {
          if (y + h > room + 0.5) {
            jump();
            y = t.head;
          }
          y += h;
        }
        end(b.fuente);
        break;
      }
      case "grafica": {
        const h = chartBox(b, page, k).h;
        if (b.titulo) para(lines(b.titulo, pt(21), page.textW, true), line(pt(21)), sp(240), sp(100), { keep: h });
        para(1, h + 2, 0, 3, { whole: true });
        end(b.fuente);
        break;
      }
      case "diagrama": {
        const h = fitDiagram(b, figureRoom(page), { theme: doc.tema, lang: doc.idioma }).h;
        if (b.titulo) para(lines(b.titulo, pt(21), page.textW, true), line(pt(21)), sp(240), sp(100), { keep: h });
        para(1, h + 2, 0, 3, { whole: true });
        end(b.fuente);
        break;
      }
      case "imagen": {
        const box = imageBox(b, page.textW, figureRoom(page).h);
        if (b.alrededor) {
          if (y + box.h > room) jump();
          beside = { take: box.w + 11, bottom: y + box.h + 7 };
          break;
        }
        para(1, box.h + 2, sp(120), sp(b.pie ? 40 : 160), { whole: true, keep: b.pie ? 16 : 0 });
        if (b.pie) para(lines(b.pie, pt(18), page.textW), line(pt(18)), sp(80), sp(240));
        break;
      }
      case "firmas":
        for (const row of signRows(b.firmantes, page)) para(1, line(body) + SIGN.space + 8 + Math.max(1, ...row.map((s) => [s.nombre, s.cargo, s.fecha].filter(Boolean).length)) * 12.6, 0, 0, { whole: true });
        para(1, 6, 0, sp(120));
        break;
      case "salto":
        jump(true);
        break;
    }
  };
  const end = (fuente?: string) => (fuente ? para(lines(fuente, pt(18), page.textW), line(pt(18)), sp(80), sp(240)) : para(1, 6, 0, sp(120)));

  if (doc.portada) jump(true);
  else {
    para(lines(doc.titulo, pt(60), page.textW, true), line(pt(60)), 0, sp(120));
    if (doc.subtitulo) para(lines(doc.subtitulo, pt(30), page.textW), line(pt(30), leading), 0, sp(200));
    if (doc.autoria) para(1, line(Math.round(20 * k) / 2, leading) + 7, 0, sp(200));
  }
  for (const s of doc.secciones) {
    if (s.titulo) para(lines(s.titulo, pt(34), page.textW, true), line(pt(34)) + 4, sp(400), sp(160), { keep: attached(s.bloques) });
    s.bloques.forEach((b, i) => block(b, s.bloques.slice(i + 1)));
  }
  return pages;
}
