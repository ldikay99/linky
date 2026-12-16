/**
 * PowerPoint por láminas: cada una con el fondo, las formas y los textos que hereda de su diseño y su patrón, y las suyas
 * encima. Las láminas salen de a una al comienzo y luego por grupos, para que la primera se vea enseguida.
 */
import type { Slide, VNode } from "../../../shared/fileView.ts";
import { Rejected } from "../extract/types.ts";
import { all, each as gather, find, findAll, flag, kid, kids, numOf, textOf, type El } from "./dom.ts";
import { HERE, background, blank, boxOf, emu, graphic, group, picture, shape, textBody, type Draw, type Place } from "./draw.ts";
import { Out, px, type Css, type Media } from "./out.ts";
import { Pack } from "./pack.ts";
import { Theme, cssColor, type ColorMap } from "./theme.ts";

const MAX_SLIDES = 500;
type Part = { path: string; root: El; tree: El | null };
type Holder = { type: string; idx: string; el: El };

export type SlidesSink = { slides: (s: Slide[], more: boolean) => void };

export function readSlides(bytes: Uint8Array, onMedia: (m: Media) => void, start: (w: number, h: number, total: number, out: Out) => SlidesSink): void {
  const pack = new Pack(bytes);
  const main = [...pack.rels("").values()].find((r) => r.type === "officeDocument")?.target ?? "ppt/presentation.xml";
  const pres = pack.xml(main);
  if (!pres) throw new Rejected("damaged", "Sin presentación");
  const rels = pack.rels(main);
  const size = kid(pres, "p:sldSz");
  const [w, h] = [emu(size?.a.cx ?? "12192000"), emu(size?.a.cy ?? "6858000")];
  let paths = all(kid(pres, "p:sldIdLst"), "p:sldId").flatMap((s) => rels.get(s.a["r:id"] ?? "")?.target ?? []);
  const number = (n: string) => Number(/(\d+)\.xml$/.exec(n)?.[1] ?? 0);
  if (!paths.length) paths = pack.names(/^ppt\/slides\/slide\d+\.xml$/).sort((a, b) => number(a) - number(b));
  if (!paths.length) throw new Rejected("damaged", "Sin láminas");
  const out = new Out(onMedia);
  if (paths.length > MAX_SLIDES) out.note(`Se muestran las primeras ${MAX_SLIDES} láminas de ${paths.length}.`);
  const total = Math.min(paths.length, MAX_SLIDES);
  const sink = start(w, h, total, out);

  const themes = new Map<string, Theme>();
  const parts = new Map<string, Part | null>();
  const part = (path: string | null): Part | null => {
    if (!path) return null;
    if (!parts.has(path)) {
      const root = pack.xml(path);
      parts.set(path, root ? { path, root, tree: kid(root, "p:cSld", "p:spTree") } : null);
    }
    return parts.get(path)!;
  };
  const styles = tableStyles(pack);
  const first = Number(pres.a.firstSlideNum ?? 1);

  let batch: Slide[] = [];
  let want = 1;
  for (let i = 0; i < total; i++) {
    batch.push(one(paths[i], i));
    if (batch.length >= want || i === total - 1) {
      sink.slides(batch, i < total - 1);
      batch = [];
      want = Math.min(8, want * 2);
    }
  }

  function one(path: string, i: number): Slide {
    const root = pack.xml(path);
    if (!root) return { body: [], background: [], title: "" };
    const slide: Part = { path, root, tree: kid(root, "p:cSld", "p:spTree") };
    const layout = part(pack.related(path, "slideLayout"));
    const master = part(layout ? pack.related(layout.path, "slideMaster") : null);
    const themePath = master ? pack.related(master.path, "theme") : null;
    const key = themePath ?? "";
    if (!themes.has(key)) themes.set(key, new Theme(themePath ? pack.xml(themePath) : null));
    const theme = themes.get(key)!;
    const over = (p: Part | null) => kid(p?.root, "p:clrMapOvr", "a:overrideClrMapping");
    const map = (over(slide) ?? over(layout) ?? kid(master?.root, "p:clrMap"))?.a as ColorMap | undefined;
    const drawOf = (p: Part): Draw => ({ out, pack, theme, map, rels: pack.rels(p.path), chartPt: 18, number: first + i });

    const chain = [slide, layout, master].filter((p): p is Part => Boolean(p));
    const bgPart = chain.find((p) => kid(p.root, "p:cSld", "p:bg"));
    const back = bgPart ? background(kid(bgPart.root, "p:cSld", "p:bg"), w, h, drawOf(bgPart)) : [];
    const holders = { layout: placeholders(layout), master: placeholders(master) };
    const txStyles = kid(master?.root, "p:txStyles");
    const body: VNode[] = [];
    const shows = (p: Part | null) => !p || p.root.a.showMasterSp === undefined || p.root.a.showMasterSp !== "0";
    if (master && shows(slide) && shows(layout)) body.push(...tree(master, false));
    if (layout && shows(slide)) body.push(...tree(layout, false));
    body.push(...tree(slide, true));

    const titleEl = findAll(slide.tree, "p:sp").find((s) => /title/i.test(find(s, "p:ph")?.a.type ?? ""));
    const notesPath = pack.related(path, "notesSlide");
    const notes = notesPath ? findAll(pack.xml(notesPath), "p:sp").filter((s) => find(s, "p:ph")?.a.type === "body").flatMap((s) => findAll(s, "a:p").map((p) => findAll(p, "a:t").map(textOf).join(""))).join("\n").trim() : "";
    return { body, background: back, title: findAll(titleEl, "a:t").map(textOf).join(" ").slice(0, 200), ...(root.a.show === "0" ? { hidden: true } : {}), ...(notes ? { notes: notes.slice(0, 20_000) } : {}) };

    function tree(p: Part, own: boolean): VNode[] {
      const d = drawOf(p);
      return gather(kids(p.tree), (e) => each(e, HERE, d, own));
    }

    function each(e: El, at: Place, d: Draw, own: boolean): VNode | null {
      switch (e.n) {
        case "p:sp":
        case "p:cxnSp":
        case "p:pic": {
          const ph = find(kids(e)[0], "p:ph");
          // Los marcadores del diseño y del patrón son guías: solo se ven los que la lámina llenó.
          if (ph && !own) return null;
          const type = ph?.a.type ?? "body";
          const twins = ph ? [match(holders.layout, type, ph.a.idx), match(holders.master, type, ph.a.idx)].filter((x): x is El => Boolean(x)) : [];
          const prs = twins.map((t) => kid(t, "p:spPr")).filter((x): x is El => Boolean(x));
          const box = boxOf(kid(e, "p:spPr", "a:xfrm"), at) ?? prs.map((s) => boxOf(kid(s, "a:xfrm"), at)).find(Boolean) ?? null;
          if (e.n === "p:pic") return picture(e, at, d, box, prs);
          const kind = !ph ? "p:otherStyle" : /title/i.test(type) ? "p:titleStyle" : /^(dt|ftr|sldNum)$/.test(type) ? "p:otherStyle" : "p:bodyStyle";
          return shape(e, at, d, {
            box,
            inherit: prs,
            text: { body: twins.map((t) => kid(t, "p:txBody", "a:bodyPr")), levels: [...twins.map((t) => kid(t, "p:txBody", "a:lstStyle")), kid(txStyles, kind), kid(pres, "p:defaultTextStyle")] },
          });
        }
        case "p:grpSp":
          return group(e, at, d, (x, a, q) => each(x, a, q, own));
        case "p:graphicFrame": {
          const b = boxOf(kid(e, "p:xfrm"), at);
          if (!b) return null;
          const data = kid(e, "a:graphic", "a:graphicData");
          const tbl = kid(data, "a:tbl");
          const inside = tbl ? table(tbl, d) : (graphic(data, b.w, b.h, d) ?? embedded(data, b.w, b.h, d));
          return out.el("div", { position: "absolute", left: px(b.x), top: px(b.y), width: px(b.w), height: tbl ? undefined : px(b.h) }, 0, inside);
        }
        case "mc:AlternateContent": {
          // Lo que una versión vieja no entiende trae un reemplazo: aquí se usa el reemplazo, que sí se sabe dibujar.
          const pick = kid(e, "mc:Fallback") ?? kid(e, "mc:Choice");
          const choice = find(kid(e, "mc:Choice"), "p:graphicFrame") && !kids(kid(e, "mc:Fallback")).length ? kid(e, "mc:Choice") : pick;
          const nodes = gather(kids(choice), (k) => each(k, at, d, own));
          return nodes.length ? out.el("div", null, 0, ...nodes) : null;
        }
        default:
          return null;
      }
    }

    /** Un objeto incrustado (una hoja, una ecuación antigua): la imagen que dejó guardada. */
    function embedded(data: El | null, bw: number, bh: number, d: Draw): VNode {
      const pic = find(data, "p:pic");
      return (pic && picture(pic, HERE, d, { x: 0, y: 0, w: bw, h: bh, rot: 0, flipH: false, flipV: false })) || blank(d, bw, bh, "Objeto incrustado");
    }

    function table(t: El, d: Draw): VNode {
      const pr = kid(t, "a:tblPr");
      const style = styles(textOf(kid(pr, "a:tableStyleId")).trim());
      const on = (k: string) => flag(pr?.a[k], pr?.a[k] !== undefined) ?? false;
      const cols = all(kid(t, "a:tblGrid"), "a:gridCol").map((c) => emu(c.a.w));
      const rows = all(t, "a:tr");
      const body = rows.map((r, ri) => {
        const cells = all(r, "a:tc");
        return out.el(
          "tr",
          { height: px(emu(r.a.h)) },
          0,
          ...cells.flatMap((c, ci): VNode[] => {
            if (c.a.hMerge === "1" || c.a.vMerge === "1") return [];
            const parts = ["wholeTbl"];
            const r0 = ri - (on("firstRow") ? 1 : 0);
            const c0 = ci - (on("firstCol") ? 1 : 0);
            if (on("bandRow") && r0 >= 0) parts.unshift(r0 % 2 ? "band2H" : "band1H");
            if (on("bandCol") && c0 >= 0) parts.unshift(c0 % 2 ? "band2V" : "band1V");
            if (on("lastCol") && ci === cells.length - 1) parts.unshift("lastCol");
            if (on("firstCol") && ci === 0) parts.unshift("firstCol");
            if (on("lastRow") && ri === rows.length - 1) parts.unshift("lastRow");
            if (on("firstRow") && ri === 0) parts.unshift("firstRow");
            const tcPr = kid(c, "a:tcPr");
            const side = (own: string, edge: string, inner: string | null): string | undefined => {
              const ln = kid(tcPr, own) ?? find(firstOf(parts.map((p) => kid(style?.(p), "a:tcStyle", "a:tcBdr", inner ?? edge) ?? (inner ? null : kid(style?.(p), "a:tcStyle", "a:tcBdr", edge)))), "a:ln");
              if (!ln || kid(ln, "a:noFill")) return undefined;
              const color = cssColor(theme.color(kid(ln, "a:solidFill"), map));
              return color ? `${px(Math.max(1, emu(ln.a.w ?? "12700")))} solid ${color}` : undefined;
            };
            const [spanC, spanR] = [numOf(c.a.gridSpan) ?? 1, numOf(c.a.rowSpan) ?? 1];
            const fill = tcPr && kids(tcPr).find((k) => /Fill$/.test(k.n));
            const styleFill = firstOf(parts.map((p) => kid(style?.(p), "a:tcStyle", "a:fill")));
            const background = fill ? cssColor(theme.color(fill.n === "a:gradFill" ? kid(fill, "a:gsLst", "a:gs") : fill, map)) : cssColor(theme.color(kid(styleFill, "a:solidFill"), map));
            const tcTx = parts.map((p) => kid(style?.(p), "a:tcTxStyle")).filter((e): e is El => Boolean(e));
            const ink = tcTx.map((e) => theme.color(e, map)).find(Boolean) ?? null;
            const css: Css = {
              padding: `${px(emu(tcPr?.a.marT ?? "45720"))} ${px(emu(tcPr?.a.marR ?? "91440"))} ${px(emu(tcPr?.a.marB ?? "45720"))} ${px(emu(tcPr?.a.marL ?? "91440"))}`,
              "vertical-align": { ctr: "middle", b: "bottom" }[tcPr?.a.anchor ?? ""] ?? "top",
              background,
              "font-weight": tcTx.some((e) => e.a.b === "on") ? 700 : undefined,
              "border-left": side("a:lnL", "a:left", ci > 0 ? "a:insideV" : null),
              "border-right": side("a:lnR", "a:right", ci + spanC < cols.length ? "a:insideV" : null),
              "border-top": side("a:lnT", "a:top", ri > 0 ? "a:insideH" : null),
              "border-bottom": side("a:lnB", "a:bottom", ri + spanR < rows.length ? "a:insideH" : null),
              "overflow-wrap": "break-word",
              "white-space": "pre-wrap",
            };
            const node = textBody(kid(c, "a:txBody"), { w: 0, h: 0 }, { body: [], levels: [kid(pres, "p:defaultTextStyle")], color: ink }, d, { table: true });
            return [out.el("td", css, { ...(spanC > 1 ? { colspan: spanC } : {}), ...(spanR > 1 ? { rowspan: spanR } : {}) }, ...(node ? [node] : []))];
          }),
        );
      });
      return out.el("table", { "border-collapse": "collapse", "table-layout": "fixed", width: px(cols.reduce((a, b) => a + b, 0)) }, 0, out.el("colgroup", null, 0, ...cols.map((c) => out.el("col", { width: px(c) }, 0))), out.el("tbody", null, 0, ...body));
    }
  }
}

const firstOf = <T,>(xs: Array<T | null | undefined>): T | null => xs.find((x): x is T => Boolean(x)) ?? null;

function placeholders(p: Part | null): Holder[] {
  return findAll(p?.tree, "p:ph").length
    ? kids(p!.tree).flatMap((el) => {
        const ph = find(kids(el)[0], "p:ph");
        return ph ? [{ type: ph.a.type ?? "body", idx: ph.a.idx ?? "", el }] : [];
      })
    : [];
}
/** El marcador del diseño o del patrón del que hereda: por número y, si no, por tipo. */
function match(list: Holder[], type: string, idx: string | undefined): El | null {
  const family = (t: string) => (/title/i.test(t) ? "title" : /^(dt|ftr|sldNum|pic|chart|tbl|media|dgm)$/.test(t) ? t : "body");
  return ((idx && list.find((h) => h.idx === idx && family(h.type) === family(type))) || list.find((h) => h.type === type) || list.find((h) => family(h.type) === family(type)) || (idx && list.find((h) => h.idx === idx)) || null)?.el ?? null;
}

/** Los estilos de tabla: los del archivo y, si usa el de siempre de PowerPoint sin guardarlo, ese mismo. */
function tableStyles(pack: Pack): (id: string) => ((part: string) => El | null) | null {
  const root = pack.xml("ppt/tableStyles.xml");
  const own = new Map(all(root, "a:tblStyle").map((s) => [s.a.styleId, s]));
  // «Estilo medio 2», con el color de énfasis de cada variante.
  const medium: Record<string, string> = { "{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}": "accent1", "{21E4AEA4-8DFA-4A89-87EB-49C32662AFE0}": "accent2", "{F5AB1C69-6EDB-4FF4-983F-18BD219EF322}": "accent3", "{00A15C55-8517-42AA-B614-E9B94910E393}": "accent4", "{7DF18680-E054-41AD-8BC1-D1AEF772440D}": "accent5", "{93296810-A885-4BE3-A3E7-6D5BEEA58F35}": "accent6", "{073A0DAA-6AF3-43AB-8588-CEC1D06C72B9}": "dk1" };
  const el = (n: string, a: Record<string, string>, ...c: El[]): El => ({ n, a, c });
  const clr = (val: string, tint?: string) => el("a:schemeClr", { val }, ...(tint ? [el("a:tint", { val: tint })] : []));
  const fill = (c: El) => el("a:fill", {}, el("a:solidFill", {}, c));
  const line = (n: string) => el(n, {}, el("a:ln", { w: "12700" }, el("a:solidFill", {}, clr("lt1"))));
  const borders = () => el("a:tcBdr", {}, ...["a:left", "a:right", "a:top", "a:bottom", "a:insideH", "a:insideV"].map(line));
  const build = (accent: string): Record<string, El> => {
    const strong = el("x", {}, el("a:tcTxStyle", { b: "on" }, clr("lt1")), el("a:tcStyle", {}, borders(), fill(clr(accent))));
    return {
      wholeTbl: el("x", {}, el("a:tcTxStyle", {}, clr("dk1")), el("a:tcStyle", {}, borders(), fill(clr(accent, "20000")))),
      band1H: el("x", {}, el("a:tcStyle", {}, fill(clr(accent, "40000")))),
      band1V: el("x", {}, el("a:tcStyle", {}, fill(clr(accent, "40000")))),
      firstRow: strong,
      lastRow: strong,
      firstCol: strong,
      lastCol: strong,
    };
  };
  return (id) => {
    const s = own.get(id);
    if (s) return (p) => kid(s, `a:${p}`);
    const accent = medium[id.toUpperCase()];
    if (!accent) return null;
    const b = build(accent);
    return (p) => b[p] ?? null;
  };
}
