/**
 * Anchos de letra (Helvetica, los mismos del PDF, en milésimas). Con ellos una gráfica o un diagrama se acomoda igual en el archivo,
 * en la imagen y en la vista previa, sin medir con el navegador.
 */
const widths = (s: string) => s.split(" ").map(Number);
const REGULAR = widths("278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584 278 333 556 556 556 556 260 556 333 737 370 556 584 333 737 333 400 584 333 333 333 556 537 278 333 333 365 556 834 834 834 611 667 667 667 667 667 667 1000 722 667 667 667 667 278 278 278 278 722 722 778 778 778 778 778 584 778 722 722 722 722 667 667 611 556 556 556 556 556 556 889 500 556 556 556 556 278 278 278 278 556 556 556 556 556 556 556 584 611 556 556 556 556 500 556 500");
const BOLD = widths("278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584 278 333 556 556 556 556 280 556 333 737 370 556 584 333 737 333 400 584 333 333 333 611 556 278 333 333 365 556 834 834 834 611 722 722 722 722 722 722 1000 722 667 667 667 667 278 278 278 278 722 722 778 778 778 778 778 584 778 722 722 722 722 667 667 611 556 556 556 556 556 556 889 556 556 556 556 556 278 278 278 278 611 611 611 611 611 611 611 584 611 611 611 611 611 556 611 556");

export function textWidth(text: string, size: number, bold = false): number {
  const table = bold ? BOLD : REGULAR;
  let n = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    n += cp >= 32 && cp <= 126 ? table[cp - 32] : cp >= 160 && cp <= 255 ? table[cp - 65] : cp > 0x2e80 ? 1000 : 600;
  }
  return (n / 1000) * size;
}

/** Un texto en renglones de un ancho dado; una palabra más larga que el renglón se parte, nunca se sale. */
export function wrapText(text: string, size: number, width: number, bold = false): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    let now = "";
    for (let w of line.split(/\s+/).filter(Boolean)) {
      if (now && textWidth(`${now} ${w}`, size, bold) <= width) {
        now += ` ${w}`;
        continue;
      }
      if (now) out.push(now);
      while (textWidth(w, size, bold) > width && w.length > 1) {
        let k = w.length - 1;
        while (k > 1 && textWidth(`${w.slice(0, k)}-`, size, bold) > width) k--;
        out.push(`${w.slice(0, k)}-`);
        w = w.slice(k);
      }
      now = w;
    }
    out.push(now);
  }
  return out.length ? out : [""];
}
