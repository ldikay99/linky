/**
 * Dibujos de Office (DrawingML): formas, imágenes, grupos, gráficas y su texto. Lo usan Word, Excel y PowerPoint; cada uno dice
 * dónde va la forma y de dónde hereda el texto. Todo sale en píxeles.
 */
import type { VNode } from "../../../shared/fileView.ts";
import { chartNode } from "./chart.ts";
import { all, each as gather, find, findAll, flag, kid, kids, numOf, textOf, type El } from "./dom.ts";
import { bulletOf, fontStack, lineOf, ordinal, px, safeLink, type Css, type Out } from "./out.ts";
import type { Pack, Rel } from "./pack.ts";
import { custom, isOpen, preset, type Outline } from "./shapes.ts";
import { cssColor, type Color, type ColorMap, type Theme } from "./theme.ts";

export const emu = (v: string | undefined | number) => (typeof v === "number" ? v : (numOf(v) ?? 0)) / 9525;
const PT = 4 / 3;

export type Draw = {
  out: Out;
  pack: Pack;
  theme: Theme;
  map?: ColorMap;
  rels: Map<string, Rel>;
  /** Letra de una gráfica que no la dice, en puntos. */
  chartPt: number;
  /** Relleno del grupo, para las formas que lo heredan. */
  groupFill?: El | null;
  /** Número de lámina, para su campo. */
  number?: number;
  /** Contenido propio de una forma (los cuadros de texto de Word). */
  inner?: (sp: El) => VNode[] | null;
};

export type Box = { x: number; y: number; w: number; h: number; rot: number; flipH: boolean; flipV: boolean };
/** Lugar de una forma dentro de su grupo. */
export type Place = { ox: number; oy: number; sx: number; sy: number };
export const HERE: Place = { ox: 0, oy: 0, sx: 1, sy: 1 };

export function boxOf(xfrm: El | null, p: Place = HERE): Box | null {
  const [off, ext] = [kid(xfrm, "a:off"), kid(xfrm, "a:ext")];
  if (!off || !ext) return null;
  return {
    x: (emu(off.a.x) - p.ox) * p.sx,
    y: (emu(off.a.y) - p.oy) * p.sy,
    w: emu(ext.a.cx) * p.sx,
    h: emu(ext.a.cy) * p.sy,
    rot: (numOf(xfrm!.a.rot) ?? 0) / 60_000,
    flipH: flag(xfrm!.a.flipH, xfrm!.a.flipH !== undefined) ?? false,
    flipV: flag(xfrm!.a.flipV, xfrm!.a.flipV !== undefined) ?? false,
  };
}
const placed = (b: Box): Css => ({ position: "absolute", left: px(b.x), top: px(b.y), width: px(b.w), height: px(b.h), transform: b.rot ? `rotate(${b.rot}deg)` : undefined });

// ---------------------------------------------------------------- rellenos y líneas

type Paint = { fill: string; defs: VNode[]; opacity?: number };
const FILL = /^a:(solidFill|gradFill|blipFill|pattFill|noFill|grpFill)$/;
export const fillEl = (e: El | null) => kids(e).find((k) => FILL.test(k.n)) ?? null;

/** Los colores de un degradado, en orden, y hacia dónde va. */
function gradient(g: El, d: Draw, ph: Color | null) {
  const stops = all(kid(g, "a:gsLst"), "a:gs")
    .map((s) => ({ at: (numOf(s.a.pos) ?? 0) / 1000, c: d.theme.color(s, d.map, ph) ?? { hex: "FFFFFF", a: 1 } }))
    .sort((a, b) => a.at - b.at);
  return { stops, angle: (numOf(kid(g, "a:lin")?.a.ang) ?? 5_400_000) / 60_000, radial: Boolean(kid(g, "a:path")) };
}

function paint(f: El | null, d: Draw, ph: Color | null, w: number, h: number): Paint {
  const { out, theme, map } = d;
  if (!f || f.n === "a:noFill") return { fill: "none", defs: [] };
  if (f.n === "a:grpFill") return paint(d.groupFill && d.groupFill.n !== "a:grpFill" ? d.groupFill : null, d, ph, w, h);
  if (f.n === "a:solidFill") {
    const c = theme.color(f, map, ph);
    return c ? { fill: `#${c.hex}`, defs: [], ...(c.a < 1 ? { opacity: c.a } : {}) } : { fill: "none", defs: [] };
  }
  if (f.n === "a:pattFill") {
    const [fg, bg] = [theme.color(kid(f, "a:fgClr"), map, ph), theme.color(kid(f, "a:bgClr"), map, ph)];
    const id = out.id();
    return {
      fill: `url(#${id})`,
      defs: [["pattern", -1, { id, width: 6, height: 6, patternUnits: "userSpaceOnUse" }, ["rect", -1, { width: 6, height: 6, fill: cssColor(bg) ?? "#FFFFFF" }], ["path", -1, { d: /horz/i.test(f.a.prst ?? "") ? "M0 3H6" : /vert/i.test(f.a.prst ?? "") ? "M3 0V6" : "M-1 1L1 -1M0 6L6 0M5 7L7 5", stroke: cssColor(fg) ?? "#000000", "stroke-width": 1 }]]],
    };
  }
  if (f.n === "a:gradFill") {
    const g = gradient(f, d, ph);
    if (!g.stops.length) return { fill: "none", defs: [] };
    const id = out.id();
    const stops: VNode[] = g.stops.map((s) => ["stop", -1, { offset: `${s.at}%`, "stop-color": `#${s.c.hex}`, ...(s.c.a < 1 ? { "stop-opacity": s.c.a } : {}) }]);
    if (g.radial) return { fill: `url(#${id})`, defs: [["radialGradient", -1, { id, cx: "50%", cy: "50%", r: "71%" }, ...stops]] };
    const a = (g.angle * Math.PI) / 180;
    const [dx, dy] = [Math.cos(a) / 2, Math.sin(a) / 2];
    const k = 1 / Math.max(Math.abs(dx), Math.abs(dy), 0.001) / 2;
    const pc = (v: number) => `${Math.round(v * 1000) / 10}%`;
    return { fill: `url(#${id})`, defs: [["linearGradient", -1, { id, x1: pc(0.5 - dx * k), y1: pc(0.5 - dy * k), x2: pc(0.5 + dx * k), y2: pc(0.5 + dy * k) }, ...stops]] };
  }
  const m = blip(f, d);
  if (!m) return { fill: "#E3E6EB", defs: [] };
  const id = out.id();
  const [l, t, r, b] = crop(f);
  const [iw, ih] = [w / Math.max(0.01, 1 - l - r), h / Math.max(0.01, 1 - t - b)];
  return { fill: `url(#${id})`, defs: [["pattern", -1, { id, width: w, height: h, patternUnits: "userSpaceOnUse" }, ["image", -1, { m, x: -l * iw, y: -t * ih, width: iw, height: ih, preserveAspectRatio: "none" }]]] };
}

/** La imagen de un relleno, por la clave con la que la pide la interfaz. Un SVG incrustado se prefiere a su copia en mapa de bits. */
function blip(f: El | null, d: Draw): string | null {
  const b = kid(f, "a:blip") ?? find(f, "a:blip");
  if (!b) return null;
  const rel = d.rels.get(b.a["r:embed"] ?? b.a["r:link"] ?? "");
  if (!rel || rel.external) return null;
  return d.out.image(d.pack, rel.target);
}
const crop = (f: El | null): [number, number, number, number] => {
  const s = kid(f, "a:srcRect");
  const v = (k: string) => (numOf(s?.a[k]) ?? 0) / 100_000;
  return [v("l"), v("t"), v("r"), v("b")];
};

type Stroke = Record<string, string | number>;
function stroke(ln: El | null, d: Draw, ph: Color | null): { attrs: Stroke; defs: VNode[]; w: number } | null {
  if (!ln || kid(ln, "a:noFill")) return null;
  const c = d.theme.color(kid(ln, "a:solidFill"), d.map, ph) ?? d.theme.color(kid(ln, "a:gradFill", "a:gsLst", "a:gs"), d.map, ph);
  if (!c) return null;
  const w = Math.max(0.75, emu(ln.a.w ?? "9525"));
  const attrs: Stroke = { stroke: `#${c.hex}`, "stroke-width": Math.round(w * 100) / 100 };
  if (c.a < 1) attrs["stroke-opacity"] = c.a;
  const dash = kid(ln, "a:prstDash")?.a.val;
  const pattern = { dash: [4, 3], sysDash: [3, 1], lgDash: [8, 3], dot: [1, 3], sysDot: [1, 1], dashDot: [4, 3, 1, 3], lgDashDot: [8, 3, 1, 3], lgDashDotDot: [8, 3, 1, 3, 1, 3], sysDashDot: [3, 1, 1, 1] }[dash ?? ""];
  if (pattern) attrs["stroke-dasharray"] = pattern.map((v) => Math.round(v * w * 10) / 10).join(" ");
  if (ln.a.cap === "rnd") attrs["stroke-linecap"] = "round";
  attrs["stroke-linejoin"] = kid(ln, "a:miter") ? "miter" : "round";
  const defs: VNode[] = [];
  for (const [end, key] of [["a:headEnd", "marker-start"], ["a:tailEnd", "marker-end"]] as const) {
    const e = kid(ln, end);
    const type = e?.a.type;
    if (!e || !type || type === "none") continue;
    const id = d.out.id();
    const size = { sm: 2, med: 3, lg: 5 };
    const len = size[(e.a.len as "sm") ?? "med"] ?? 3;
    const wide = size[(e.a.w as "sm") ?? "med"] ?? 3;
    const shape: VNode =
      type === "oval" ? ["path", -1, { d: "M0 5A5 5 0 1 1 10 5A5 5 0 1 1 0 5Z", fill: `#${c.hex}` }] : type === "diamond" ? ["path", -1, { d: "M0 5L5 0L10 5L5 10Z", fill: `#${c.hex}` }] : type === "arrow" ? ["path", -1, { d: "M1 1L9 5L1 9", fill: "none", stroke: `#${c.hex}`, "stroke-width": 2 }] : ["path", -1, { d: type === "stealth" ? "M0 0L10 5L0 10L3 5Z" : "M0 0L10 5L0 10Z", fill: `#${c.hex}` }];
    defs.push(["marker", -1, { id, viewBox: "0 0 10 10", refX: type === "oval" || type === "diamond" ? 5 : 9, refY: 5, markerWidth: len, markerHeight: wide, orient: "auto-start-reverse" }, shape]);
    attrs[key] = `url(#${id})`;
  }
  return { attrs, defs, w };
}

/** Lo que la forma toma del tema cuando no dice su relleno, su línea o el color de su letra. */
function styled(style: El | null, d: Draw) {
  const ref = (k: string) => {
    const r = kid(style, `a:${k}`);
    return r ? { idx: numOf(r.a.idx) ?? 0, ph: d.theme.color(r, d.map) } : null;
  };
  const [line, fill] = [ref("lnRef"), ref("fillRef")];
  return {
    fill: fill?.idx ? ((fill.idx > 1000 ? d.theme.backs[fill.idx - 1001] : d.theme.fills[fill.idx - 1]) ?? null) : null,
    fillPh: fill?.ph ?? null,
    line: line?.idx ? (d.theme.lines[line.idx - 1] ?? null) : null,
    linePh: line?.ph ?? null,
    font: ref("fontRef")?.ph ?? null,
  };
}

/** El contorno con su relleno y su línea, del tamaño de la forma. */
function outline(b: Box, spPr: El | null, style: El | null, d: Draw, inherit: El[] = []): { svg: VNode | null; name: string; filter?: string } {
  const pick = (get: (e: El) => El | null) => [spPr, ...inherit].reduce<El | null>((got, e) => got ?? (e ? get(e) : null), null);
  const st = styled(style, d);
  const geom = pick((e) => kid(e, "a:prstGeom") ?? kid(e, "a:custGeom"));
  const name = geom?.n === "a:custGeom" ? "custom" : (geom?.a.prst ?? "rect");
  const [w, h] = [Math.max(b.w, 0.01), Math.max(b.h, 0.01)];
  const adj: Record<string, number> = {};
  for (const g of kids(kid(geom, "a:avLst"))) adj[g.a.name ?? ""] = numOf((g.a.fmla ?? "").replace("val ", "")) ?? 0;
  const shape: Outline = (name === "custom" ? custom(geom!, w, h) : null) ?? preset(name, w, h, adj);
  const own = pick(fillEl);
  const fill = isOpen(name) ? paint(null, d, null, w, h) : own ? paint(own, d, null, w, h) : paint(st.fill, d, st.fillPh, w, h);
  const lnOwn = pick((e) => kid(e, "a:ln"));
  // Una línea que solo cambia el grosor sigue usando el color del tema.
  const lnFill = lnOwn && kids(lnOwn).some((k) => FILL.test(k.n));
  const ln = lnOwn && !lnFill && st.line ? { ...st.line, a: { ...st.line.a, ...lnOwn.a }, c: [...st.line.c.filter((c) => typeof c === "string" || !lnOwn.c.some((o) => typeof o !== "string" && o.n === c.n)), ...lnOwn.c] } : (lnOwn ?? st.line);
  const line = stroke(ln, d, st.linePh);
  const shadow = pick((e) => kid(e, "a:effectLst", "a:outerShdw"));
  let filter: string | undefined;
  if (shadow) {
    const a = ((numOf(shadow.a.dir) ?? 0) / 60_000 / 180) * Math.PI;
    const r = emu(shadow.a.dist ?? "0");
    const c = cssColor(d.theme.color(shadow, d.map));
    if (c) filter = `drop-shadow(${px(r * Math.cos(a))} ${px(r * Math.sin(a))} ${px(emu(shadow.a.blurRad ?? "0") / 2)} ${c})`;
  }
  if (fill.fill === "none" && !line) return { svg: null, name, filter };
  const defs = [...fill.defs, ...(line?.defs ?? [])];
  const flip = b.flipH || b.flipV ? `scale(${b.flipH ? -1 : 1},${b.flipV ? -1 : 1})` : undefined;
  return {
    name,
    filter,
    svg: [
      "svg",
      d.out.style({ position: "absolute", left: 0, top: 0, overflow: "visible", transform: flip, filter }),
      { width: Math.round(w * 100) / 100, height: Math.round(h * 100) / 100, viewBox: `0 0 ${Math.round(w * 100) / 100} ${Math.round(h * 100) / 100}`, "aria-hidden": "true" },
      ...(defs.length ? [["defs", -1, 0, ...defs] as VNode] : []),
      ["path", -1, { d: shape.d || "M0 0", fill: fill.fill, ...(fill.opacity !== undefined ? { "fill-opacity": fill.opacity } : {}), ...(shape.evenOdd ? { "fill-rule": "evenodd" } : {}), ...(line?.attrs ?? {}) }],
      ...(shape.over && line ? [["path", -1, { d: shape.over, fill: "none", ...line.attrs }] as VNode] : []),
    ],
  };
}

// ---------------------------------------------------------------- texto

/** De dónde hereda el texto, de lo más propio a lo más general: listas de estilo por nivel. */
export type TextFrom = { body: Array<El | null>; levels: Array<El | null>; /** Color de la letra según el estilo de la forma. */ color?: Color | null; /** Tamaño si nadie lo dice, en puntos. */ pt?: number };

export function textBody(tx: El | null, b: { w: number; h: number }, from: TextFrom, d: Draw, o: { shape?: string; table?: boolean; css?: Css } = {}): VNode | null {
  if (!tx) return null;
  const { out } = d;
  const bodies = [kid(tx, "a:bodyPr"), ...from.body].filter((e): e is El => Boolean(e));
  const prop = (k: string) => bodies.find((e) => e.a[k] !== undefined)?.a[k];
  const fit = bodies.map((e) => kid(e, "a:normAutofit")).find(Boolean);
  const scale = (numOf(fit?.a.fontScale) ?? 100_000) / 100_000;
  const squeeze = (numOf(fit?.a.lnSpcReduction) ?? 0) / 100_000;
  const lists = [kid(tx, "a:lstStyle"), ...from.levels].filter((e): e is El => Boolean(e));
  const paras = paragraphs(all(tx, "a:p"), lists, from, d, scale, squeeze);
  if (o.table) return out.el("div", null, 0, ...paras);
  const inset = (k: string, def: number) => (prop(k) !== undefined ? emu(prop(k)) : def);
  // El texto de un óvalo o un rombo va dentro del rectángulo que cabe en la forma.
  const [ix, iy] = o.shape === "ellipse" || o.shape === "flowChartConnector" ? [b.w * 0.146, b.h * 0.146] : /^(diamond|flowChartDecision)$/.test(o.shape ?? "") ? [b.w / 4, b.h / 4] : /^(triangle|flowChartExtract)$/.test(o.shape ?? "") ? [b.w / 4, b.h / 4] : [0, 0];
  const anchor = prop("anchor") ?? "t";
  const vert = prop("vert") ?? "horz";
  const turned = vert === "vert270" ? { "writing-mode": "vertical-rl", transform: "rotate(180deg)" } : /vert/i.test(vert) ? { "writing-mode": "vertical-rl" } : {};
  const cols = numOf(prop("numCol")) ?? 1;
  const free = prop("wrap") === "none";
  return out.el(
    "div",
    {
      position: "absolute",
      inset: 0,
      "box-sizing": "border-box",
      padding: `${px(inset("tIns", 4.8) + (o.shape === "triangle" ? b.h / 2 : iy))} ${px(inset("rIns", 9.6) + ix)} ${px(inset("bIns", 4.8) + (o.shape === "triangle" ? 0 : iy))} ${px(inset("lIns", 9.6) + ix)}`,
      display: "flex",
      "flex-direction": "column",
      "justify-content": anchor === "ctr" ? "safe center" : anchor === "b" ? "flex-end" : "flex-start",
      "align-items": prop("anchorCtr") === "1" || free ? "center" : undefined,
      "white-space": "pre-wrap",
      "overflow-wrap": "break-word",
      ...turned,
      ...o.css,
    },
    0,
    out.el("div", { "column-count": cols > 1 ? cols : undefined, "column-gap": cols > 1 ? px(emu(prop("spcCol") ?? "0")) : undefined, "white-space": free ? "pre" : undefined, height: cols > 1 ? "100%" : undefined }, 0, ...paras),
  );
}

const NUMBERED: Record<string, [string, string, string]> = { arabicPeriod: ["decimal", "", "."], arabicParenR: ["decimal", "", ")"], arabicParenBoth: ["decimal", "(", ")"], arabicPlain: ["decimal", "", ""], alphaLcPeriod: ["lowerLetter", "", "."], alphaLcParenR: ["lowerLetter", "", ")"], alphaLcParenBoth: ["lowerLetter", "(", ")"], alphaUcPeriod: ["upperLetter", "", "."], alphaUcParenR: ["upperLetter", "", ")"], alphaUcParenBoth: ["upperLetter", "(", ")"], romanLcPeriod: ["lowerRoman", "", "."], romanLcParenR: ["lowerRoman", "", ")"], romanUcPeriod: ["upperRoman", "", "."], romanUcParenR: ["upperRoman", "", ")"] };

function paragraphs(ps: El[], lists: El[], from: TextFrom, d: Draw, scale: number, squeeze: number): VNode[] {
  const { out, theme, map } = d;
  const count: number[] = [];
  return ps.map((p, index) => {
    const own = kid(p, "a:pPr");
    const lvl = numOf(own?.a.lvl) ?? 0;
    const levels = [own, ...lists.map((l) => kid(l, `a:lvl${lvl + 1}pPr`) ?? kid(l, "a:defPPr"))].filter((e): e is El => Boolean(e));
    const attr = (k: string) => levels.find((e) => e.a[k] !== undefined)?.a[k];
    const child = (...names: string[]) => {
      for (const e of levels) for (const n of names) if (kid(e, n)) return kid(e, n);
      return null;
    };
    const defs = levels.map((e) => kid(e, "a:defRPr")).filter((e): e is El => Boolean(e));
    const runCss = (r: El | null): { css: Css; pt: number; font: string } => {
      const chain = [r, ...defs].filter((e): e is El => Boolean(e));
      const a = (k: string) => chain.find((e) => e.a[k] !== undefined)?.a[k];
      const c = (n: string) => chain.map((e) => kid(e, n)).find(Boolean) ?? null;
      const pt = ((numOf(a("sz")) ?? (from.pt ?? 18) * 100) / 100) * scale;
      const font = theme.font(c("a:latin")?.a.typeface) ?? theme.minor;
      const base = numOf(a("baseline")) ?? 0;
      const inkOf = (e: El | null) => (kid(e, "a:solidFill") ? theme.color(kid(e, "a:solidFill"), map) : kid(e, "a:gradFill") ? theme.color(kid(e, "a:gradFill", "a:gsLst", "a:gs"), map) : null);
      // Primero lo que dice el propio texto, luego el estilo de la forma o de la tabla, y al final lo heredado.
      const solid = inkOf(r) ?? inkOf(kid(own, "a:defRPr")) ?? from.color ?? defs.map(inkOf).find(Boolean);
      const under = a("u");
      const lines = [under && under !== "none" ? "underline" : "", /sng|dbl/.test(a("strike") ?? "") ? "line-through" : ""].filter(Boolean).join(" ");
      const spc = numOf(a("spc"));
      return {
        pt,
        font,
        css: {
          "font-family": fontStack(font),
          "font-size": px(pt * PT * (base ? 0.66 : 1)),
          "font-weight": flag(a("b"), a("b") !== undefined) ? 700 : undefined,
          "font-style": flag(a("i"), a("i") !== undefined) ? "italic" : undefined,
          "text-decoration": lines || undefined,
          "vertical-align": base > 0 ? "super" : base < 0 ? "sub" : undefined,
          "text-transform": a("cap") === "all" ? "uppercase" : undefined,
          "font-variant": a("cap") === "small" ? "small-caps" : undefined,
          "letter-spacing": spc ? px((spc / 100) * PT) : undefined,
          color: cssColor(solid) ?? `#${theme.scheme("tx1", map)}`,
          background: cssColor(theme.color(c("a:highlight"), map)),
        },
      };
    };
    const runs: VNode[] = [];
    let biggest = 0;
    let face = "";
    for (const r of kids(p)) {
      if (r.n === "a:br") {
        runs.push(["br", -1, 0]);
        continue;
      }
      if (r.n !== "a:r" && r.n !== "a:fld") {
        if (/^(mc:AlternateContent|a14:m|m:oMath)/.test(r.n)) runs.push(findAll(r, "m:t").map(textOf).join(""));
        continue;
      }
      const rPr = kid(r, "a:rPr");
      const s = runCss(rPr);
      if (s.pt > biggest) [biggest, face] = [s.pt, s.font];
      const value = r.n === "a:fld" && r.a.type === "slidenum" && d.number !== undefined ? String(d.number) : textOf(kid(r, "a:t"));
      const link = kid(rPr, "a:hlinkClick");
      const href = link && safeLink(d.rels.get(link.a["r:id"] ?? "")?.target);
      if (href) runs.push(out.el("a", { ...s.css, color: `#${theme.scheme("hlink", map)}`, "text-decoration": "underline" }, { href }, value));
      else runs.push(out.el("span", s.css, 0, value));
    }
    const end = runCss(kid(p, "a:endParaRPr"));
    if (!biggest) [biggest, face] = [end.pt, end.font];

    const spacing = (n: string): { css: string; factor?: number } | null => {
      const e = child(n);
      const pct = numOf(kid(e, "a:spcPct")?.a.val?.replace("%", "000"));
      const pts = numOf(kid(e, "a:spcPts")?.a.val);
      return pct !== undefined ? { css: px((pct / 100_000) * biggest * PT * 1.2), factor: pct / 100_000 } : pts !== undefined ? { css: px((pts / 100) * PT * scale) } : null;
    };
    const ln = spacing("a:lnSpc");
    const marL = emu(attr("marL") ?? "0");
    const indent = emu(attr("indent") ?? "0");
    const align = { l: undefined, ctr: "center", r: "right", just: "justify", dist: "justify" }[attr("algn") ?? "l"];

    // La viñeta más cercana: ninguna, un carácter o un número.
    let bullet: VNode | null = null;
    const mark = levels.map((e) => kids(e).find((k) => /^a:bu(None|Char|AutoNum|Blip)$/.test(k.n))).find(Boolean);
    if (mark?.n !== "a:buAutoNum") count.length = Math.min(count.length, lvl);
    if (mark && mark.n !== "a:buNone" && runs.length) {
      const first = runCss(kid(kid(p, "a:r"), "a:rPr"));
      const size = (numOf(child("a:buSzPct")?.a.val?.replace("%", "000")) ?? 100_000) / 100_000;
      const font = child("a:buFont")?.a.typeface;
      let text = "•";
      if (mark.n === "a:buChar") text = bulletOf(mark.a.char ?? "•", font);
      else if (mark.n === "a:buAutoNum") {
        count.length = lvl + 1;
        count[lvl] = (count[lvl] ?? (numOf(mark.a.startAt) ?? 1) - 1) + 1;
        const [fmt, pre, post] = NUMBERED[mark.a.type ?? ""] ?? ["decimal", "", "."];
        text = `${pre}${ordinal(count[lvl], fmt)}${post}`;
      }
      bullet = out.el("span", { display: "inline-block", "min-width": indent < 0 ? px(-indent) : "1.2em", "text-indent": 0, "text-align": "left", "font-size": px(first.pt * PT * size), "font-family": mark.n === "a:buAutoNum" ? first.css["font-family"] : undefined, "font-weight": mark.n === "a:buAutoNum" ? first.css["font-weight"] : undefined, color: cssColor(theme.color(child("a:buClr"), map)) ?? first.css.color }, { "aria-hidden": "true" }, text);
    }
    const single = lineOf(face);
    return out.el(
      "p",
      {
        margin: 0,
        "margin-top": index ? spacing("a:spcBef")?.css : undefined,
        "margin-bottom": spacing("a:spcAft")?.css,
        "padding-left": marL ? px(marL) : undefined,
        "text-indent": indent ? px(indent) : undefined,
        "text-align": align,
        "line-height": ln && ln.factor === undefined ? ln.css : Math.round(single * Math.max(0.6, (ln?.factor ?? 1) - squeeze) * 1000) / 1000,
        "font-size": px(biggest * PT),
        "font-family": runs.length ? undefined : fontStack(face),
      },
      0,
      ...(bullet ? [bullet] : []),
      ...(runs.length ? runs : ["​"]),
    );
  });
}

// ---------------------------------------------------------------- formas

/** El texto alternativo que le puso quien hizo el archivo. */
const altOf = (nv: El | null) => {
  const c = kids(nv).find((k) => /cNvPr$/.test(k.n));
  return c?.a.descr || c?.a.title || "";
};
const hidden = (nv: El | null) => kids(nv).some((k) => /cNvPr$/.test(k.n) && flag(k.a.hidden, k.a.hidden !== undefined));

export type ShapeFrom = { inherit?: El[]; text?: TextFrom; box?: Box | null };

/** Una forma con su texto (`p:sp`, `wps:wsp`, `xdr:sp`, `dsp:sp`, conectores). */
export function shape(sp: El, at: Place, d: Draw, from: ShapeFrom = {}): VNode | null {
  const local = (n: string) => kids(sp).find((k) => k.n.endsWith(`:${n}`)) ?? null;
  const nv = kids(sp).find((k) => /:nv(Sp|CxnSp)Pr$/.test(k.n)) ?? null;
  if (hidden(nv)) return null;
  const spPr = local("spPr");
  const b = from.box ?? boxOf(kid(spPr, "a:xfrm"), at);
  if (!b) return null;
  const style = local("style");
  const o = outline(b, spPr, style, d, from.inherit);
  const inner = d.inner?.(sp);
  const tx = local("txBody");
  const st = styled(style, d);
  const body = inner ?? (tx && findAll(tx, "a:p").some((p) => kids(p).some((k) => k.n === "a:r" || k.n === "a:fld")) ? [textBody(tx, b, { ...(from.text ?? { body: [], levels: [] }), color: st.font ?? from.text?.color }, d, { shape: o.name })!] : []);
  if (!o.svg && !body.length) return null;
  const alt = altOf(nv);
  return d.out.el("div", placed(b), alt && !body.length ? { role: "img", "aria-label": alt } : 0, ...(o.svg ? [o.svg] : []), ...body);
}

/** Una imagen, con su recorte, su marco y, si tiene otra forma, recortada a ella. */
export function picture(pic: El, at: Place, d: Draw, box?: Box | null, inherit: El[] = []): VNode | null {
  const nv = kids(pic).find((k) => /:nvPicPr$/.test(k.n)) ?? null;
  if (hidden(nv)) return null;
  const spPr = kids(pic).find((k) => k.n.endsWith(":spPr")) ?? null;
  const b = box ?? boxOf(kid(spPr, "a:xfrm"), at) ?? (inherit[0] ? boxOf(kid(inherit[0], "a:xfrm"), at) : null);
  if (!b) return null;
  const fill = kids(pic).find((k) => k.n.endsWith(":blipFill")) ?? null;
  const m = blip(fill, d);
  const [l, t, r, bt] = crop(fill);
  const alt = altOf(nv);
  const geom = kid(spPr, "a:prstGeom")?.a.prst ?? "rect";
  const radius = geom === "ellipse" ? "50%" : geom === "roundRect" ? px(Math.min(b.w, b.h) * 0.1667) : undefined;
  const ln = stroke(kid(spPr, "a:ln"), d, null);
  const alpha = find(kid(fill, "a:blip") ?? find(fill, "a:blip"), "a:alphaModFix")?.a.amt;
  const flip = b.flipH || b.flipV ? `scale(${b.flipH ? -1 : 1},${b.flipV ? -1 : 1})` : undefined;
  if (!m) return d.out.el("div", { ...placed(b), background: "#EEF0F3", border: "1px dashed #9AA3AF", "box-sizing": "border-box", display: "flex", "align-items": "center", "justify-content": "center", "font-size": "12px", color: "#5B6572", overflow: "hidden" }, { role: "img", "aria-label": alt || "Imagen que no se puede mostrar" }, "Imagen");
  const [kw, kh] = [1 / Math.max(0.01, 1 - l - r), 1 / Math.max(0.01, 1 - t - bt)];
  return d.out.el(
    "div",
    { ...placed(b), overflow: "hidden", "border-radius": radius, "box-sizing": "border-box", outline: ln ? `${px(ln.w)} solid ${String(ln.attrs.stroke)}` : undefined, opacity: alpha ? Number(alpha) / 100_000 : undefined },
    0,
    d.out.el("img", { position: "absolute", "max-width": "none", width: `${kw * 100}%`, height: `${kh * 100}%`, left: `${-l * kw * 100}%`, top: `${-t * kh * 100}%`, transform: flip }, { m, alt }),
  );
}

/** Lo que hay dentro de un grupo, llevado a las medidas del grupo. */
export function group(g: El, at: Place, d: Draw, each: (e: El, at: Place, d: Draw) => VNode | null, box?: Box | null): VNode | null {
  const pr = kids(g).find((k) => k.n.endsWith(":grpSpPr")) ?? null;
  const x = kid(pr, "a:xfrm");
  const b = box ?? boxOf(x, at);
  if (!b) return d.out.el("div", null, 0, ...gather(kids(g), (k) => each(k, at, d)));
  const [co, ce] = [kid(x, "a:chOff"), kid(x, "a:chExt")];
  const inner: Place = { ox: emu(co?.a.x ?? kid(x, "a:off")?.a.x), oy: emu(co?.a.y ?? kid(x, "a:off")?.a.y), sx: ce && emu(ce.a.cx) ? b.w / emu(ce.a.cx) : 1, sy: ce && emu(ce.a.cy) ? b.h / emu(ce.a.cy) : 1 };
  const flip = b.flipH || b.flipV ? ` scale(${b.flipH ? -1 : 1},${b.flipV ? -1 : 1})` : "";
  const sub: Draw = { ...d, groupFill: fillEl(pr) ?? d.groupFill };
  return d.out.el("div", { ...placed(b), transform: b.rot || flip ? `rotate(${b.rot}deg)${flip}` : undefined }, 0, ...gather(kids(g), (k) => each(k, inner, sub)));
}

/** Lo que trae un marco: una gráfica o un SmartArt (con el dibujo que guarda Office). null: otra cosa, que resuelve quien llama. */
export function graphic(data: El | null, w: number, h: number, d: Draw): VNode | null {
  const c = find(data, "c:chart");
  if (c) {
    const rel = d.rels.get(c.a["r:id"] ?? "");
    const root = rel && !rel.external ? d.pack.xml(rel.target) : null;
    return chartNode(root, w, h, d.theme, d.map, d.out, d.chartPt);
  }
  if (find(data, "cx:chart") || /chartex/.test(data?.a.uri ?? "")) {
    d.out.note("Trae una gráfica de un tipo nuevo de Office (cascada, embudo, mapa…) que aquí no se dibuja.");
    return blank(d, w, h, "Gráfica");
  }
  const ids = find(data, "dgm:relIds");
  if (!ids) return null;
  const dm = d.rels.get(ids.a["r:dm"] ?? "")?.target;
  // El dibujo ya calculado va en una parte aparte, con el mismo número que los datos.
  const own = [...d.rels.values()].filter((r) => r.type === "diagramDrawing").map((r) => r.target);
  const n = /(\d+)\.xml$/.exec(dm ?? "")?.[1];
  const part = own.find((t) => n && t.endsWith(`drawing${n}.xml`)) ?? (own.length === 1 ? own[0] : null);
  const tree = part ? kid(d.pack.xml(part), "dsp:spTree") : null;
  if (!tree) {
    d.out.note("Trae un diagrama SmartArt sin su dibujo: se ve el texto, no la forma.");
    const words = findAll(dm ? d.pack.xml(dm) : null, "a:t").map(textOf).filter((t) => t.trim());
    return blank(d, w, h, words.join(" · ") || "Diagrama");
  }
  const sub: Draw = { ...d, rels: d.pack.rels(part!) };
  const each = (e: El, at: Place, q: Draw): VNode | null => (e.n === "dsp:sp" ? diagramShape(e, at, q) : e.n === "dsp:grpSp" ? group(e, at, q, each) : null);
  return d.out.el("div", { position: "absolute", inset: 0 }, 0, ...gather(kids(tree), (e) => each(e, HERE, sub)));
}

/** En un SmartArt el texto puede ir en un recuadro distinto del de la forma. */
function diagramShape(sp: El, at: Place, d: Draw): VNode | null {
  const node = shape(sp, at, d, { text: { body: [], levels: [], pt: 18 } });
  const [b, t] = [boxOf(kid(sp, "dsp:spPr", "a:xfrm"), at), boxOf(kid(sp, "dsp:txXfrm"), at)];
  if (!node || typeof node === "string" || !b || !t) return node;
  const last = node[node.length - 1];
  if (!Array.isArray(last) || last[0] !== "div") return node;
  return [...node.slice(0, -1), d.out.el("div", { position: "absolute", left: px(t.x - b.x), top: px(t.y - b.y), width: px(t.w), height: px(t.h) }, 0, last)] as unknown as VNode;
}

export const blank = (d: Draw, w: number, h: number, text: string): VNode => d.out.el("div", { width: px(w), height: px(h), "box-sizing": "border-box", border: "1px dashed #9AA3AF", background: "#F4F6F9", color: "#5B6572", display: "flex", "align-items": "center", "justify-content": "center", "text-align": "center", "font-size": "13px", overflow: "hidden" }, 0, text);

/** El fondo de una lámina: color, degradado o imagen. */
export function background(bg: El | null, w: number, h: number, d: Draw): VNode[] {
  const pr = kid(bg, "p:bgPr");
  const ref = kid(bg, "p:bgRef");
  const idx = numOf(ref?.a.idx) ?? 0;
  const p = pr ? paint(fillEl(pr), d, null, w, h) : ref ? paint((idx > 1000 ? d.theme.backs[idx - 1001] : d.theme.fills[idx - 1]) ?? null, d, d.theme.color(ref, d.map), w, h) : null;
  if (!p || p.fill === "none") return [];
  return [["svg", d.out.style({ position: "absolute", left: 0, top: 0 }), { width: w, height: h, viewBox: `0 0 ${w} ${h}`, "aria-hidden": "true" }, ...(p.defs.length ? [["defs", -1, 0, ...p.defs] as VNode] : []), ["rect", -1, { width: w, height: h, fill: p.fill, ...(p.opacity !== undefined ? { "fill-opacity": p.opacity } : {}) }]]];
}
