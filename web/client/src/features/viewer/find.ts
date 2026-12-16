/**
 * Buscar en lo que ya está dibujado, sin cambiarlo: las coincidencias se marcan con los resaltados del navegador. Sirve igual para
 * las páginas de un Word, una lámina, un PDF, un correo o un documento de Linky, con el zoom que tenga.
 */

/** Sin tildes ni mayúsculas, letra por letra: las posiciones siguen siendo las del texto. */
export const fold = (s: string) => {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    out += c < "\u0080" ? c.toLowerCase() : (c.normalize("NFD")[0] ?? c).toLowerCase().slice(0, 1) || c;
  }
  return out.replace(/[ \n\t]/g, " ");
};

const BLOCK = "p,h1,h2,h3,h4,h5,h6,td,th,li,tr,figcaption,summary,pre,text,section,article,header,footer,.line";

/** Dónde está el texto, aunque pase de un tramo con formato a otro. `join`: todo el contenido es un solo renglón (una página de PDF). */
export function findIn(roots: Array<Node | null | undefined>, query: string, max = 2000, join = false): Range[] {
  const q = fold(query.trim());
  const out: Range[] = [];
  if (!q) return out;
  for (const root of roots) {
    if (!root) continue;
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let block: Element | null = null;
    let nodes: Text[] = [];
    let text = "";
    const flush = () => {
      for (let at = text.indexOf(q); at >= 0 && out.length < max; at = text.indexOf(q, at + q.length)) {
        const r = document.createRange();
        let pos = 0;
        for (const n of nodes) {
          const end = pos + n.length;
          if (at >= pos && at < end) r.setStart(n, at - pos);
          if (at + q.length > pos && at + q.length <= end) {
            r.setEnd(n, at + q.length - pos);
            break;
          }
          pos = end;
        }
        out.push(r);
      }
      nodes = [];
      text = "";
    };
    while (walk.nextNode()) {
      const n = walk.currentNode as Text;
      if (!n.length || n.parentElement?.closest("style,script,[hidden]")) continue;
      const own = join ? null : (n.parentElement?.closest(BLOCK) ?? null);
      if (own !== block) {
        flush();
        block = own;
      }
      nodes.push(n);
      text += fold(n.data);
    }
    flush();
  }
  return out;
}

type Highlights = { set(k: string, v: unknown): void; delete(k: string): void };
const registry = () => (globalThis.CSS as unknown as { highlights?: Highlights } | undefined)?.highlights;
const Mark = () => (globalThis as unknown as { Highlight?: new (...r: Range[]) => { priority: number } }).Highlight;

/** Marca todas y, con otro color, la actual. */
export function mark(all: Range[], current: number) {
  const [h, M] = [registry(), Mark()];
  if (!h || !M) return;
  h.delete("linky-find");
  h.delete("linky-find-on");
  if (!all.length) return;
  h.set("linky-find", new M(...all));
  const on = all[current];
  if (on) {
    const m = new M(on);
    m.priority = 1;
    h.set("linky-find-on", m);
  }
}

/** Deja una coincidencia a la vista, en el centro. */
export function reveal(scroller: HTMLElement, r: Range) {
  // Una página que aún no se dibuja da medidas aproximadas: primero se acerca y luego se ajusta.
  (r.startContainer.parentElement?.closest("[data-page],section,article") as HTMLElement | null)?.scrollIntoView({ block: "nearest" });
  for (let i = 0; i < 2; i++) {
    const [b, v] = [r.getBoundingClientRect(), scroller.getBoundingClientRect()];
    if (!b.width && !b.height) return;
    if (b.top < v.top + 24 || b.bottom > v.bottom - 24) scroller.scrollTop += b.top - v.top - v.height * 0.4;
    if (b.left < v.left + 12 || b.right > v.right - 12) scroller.scrollLeft += b.left - v.left - v.width * 0.35;
  }
}
