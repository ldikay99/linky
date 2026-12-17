/**
 * Word con su formato: estilos con su herencia, numeración, tablas con su estilo, imágenes y formas, encabezados y pies, notas,
 * columnas y cambios marcados. Un .docx no dice dónde termina cada página (eso sale de medir el texto): aquí sale cada sección
 * con su hoja y sus bloques, y la interfaz los mide y los reparte (features/viewer/paginate.ts).
 *
 * Atributos que usa el reparto: `keep` va con lo que sigue, `brk` empieza página, `sb` espacio antes del párrafo, `tabs` sus
 * tabulaciones, `hd` fila de título que se repite, `f` campo de página, `fn` llamada a una nota, `ax…` dibujo con lugar propio.
 */
import type { DocItem, DocSection, VAttrs, VElem, VNode } from "../../../shared/fileView.ts";
import { Rejected } from "../extract/types.ts";
import { all, each as gather, find, findAll, flag, kid, kids, numOf, textOf, type El } from "./dom.ts";
import { HERE, emu, graphic, group, picture, shape, type Box, type Draw, type Place } from "./draw.ts";
import { mathNode } from "./math.ts";
import { Out, bulletOf, fontStack, lineOf, ordinal, px, safeLink, type Css, type Media } from "./out.ts";
import { Pack, type Rel } from "./pack.ts";
import { Theme, isDark, type ColorMap } from "./theme.ts";

const tw = (v: string | undefined) => {
  const n = numOf(v);
  return n === undefined ? undefined : n / 15;
};
const PT = 4 / 3;
const HIGHLIGHT: Record<string, string> = { yellow: "#FFFF00", green: "#00FF00", cyan: "#00FFFF", magenta: "#FF00FF", blue: "#0000FF", red: "#FF0000", darkBlue: "#000080", darkCyan: "#008080", darkGreen: "#008000", darkMagenta: "#800080", darkRed: "#800000", darkYellow: "#808000", darkGray: "#808080", lightGray: "#C0C0C0", black: "#000000", white: "#FFFFFF" };
/** Cuánto se entrega de una vez: poco al comienzo, para que la primera página salga pronto. */
const FIRST = 40, MOST = 400;
const MAX_BLOCKS = 60_000;

const val = (e: El | null | undefined) => e?.a["w:val"];
type Chain = El[];
/** Los que reciben formato condicional de una tabla: de lo más propio a lo más general. */
type InTable = { p: Chain; r: Chain } | null;
type Ctx = { rels: Map<string, Rel>; draw: Draw; table: InTable; depth: number; notes: string[] };
type Level = { fmt: string; text: string; start: number; suff: string; jc: string; pPr: El | null; rPr: El | null };

export function readWord(bytes: Uint8Array, onMedia: (m: Media) => void, start: (out: Out) => (items: DocItem[], more: boolean) => void): void {
  const pack = new Pack(bytes);
  const main = [...pack.rels("").values()].find((r) => r.type === "officeDocument")?.target ?? "word/document.xml";
  const body = kid(pack.xml(main), "w:body");
  if (!body) throw new Rejected("damaged", "Sin cuerpo");
  const out = new Out(onMedia);
  const give = start(out);
  new Word(pack, main, body, out).run(give);
}

class Word {
  private readonly pack: Pack;
  private readonly main: string;
  private readonly body: El;
  private readonly out: Out;
  private readonly theme: Theme;
  private readonly map: ColorMap | undefined;
  private readonly styles = new Map<string, El>();
  private readonly chains = new Map<string, Chain>();
  private readonly byDefault: Record<string, string> = {};
  private readonly baseP: El | null;
  private readonly baseR: El | null;
  private readonly nums = new Map<string, { abs: string; levels: Map<number, Level> }>();
  private readonly counters = new Map<string, number[]>();
  private readonly settings: El | null;
  private readonly modern: boolean;
  private readonly tab: number;
  private readonly footnotes: El | null;
  private readonly endnotes: El | null;
  private readonly foot = new Map<string, number>();
  private readonly ends: string[] = [];
  private blocks = 0;

  constructor(pack: Pack, main: string, body: El, out: Out) {
    this.pack = pack;
    this.main = main;
    this.body = body;
    this.out = out;
    const part = (t: string) => {
      const p = pack.related(main, t);
      return p ? pack.xml(p) : null;
    };
    this.theme = new Theme(part("theme"));
    const st = part("styles");
    for (const s of all(st, "w:style")) {
      this.styles.set(s.a["w:styleId"] ?? "", s);
      if (flag(s.a["w:default"], s.a["w:default"] !== undefined)) this.byDefault[s.a["w:type"] ?? ""] = s.a["w:styleId"] ?? "";
    }
    this.baseP = kid(st, "w:docDefaults", "w:pPrDefault", "w:pPr");
    this.baseR = kid(st, "w:docDefaults", "w:rPrDefault", "w:rPr");
    this.settings = part("settings");
    const cm = kid(this.settings, "w:clrSchemeMapping");
    const to = (v: string | undefined) => ({ dark1: "dk1", light1: "lt1", dark2: "dk2", light2: "lt2", hyperlink: "hlink", followedHyperlink: "folHlink" })[v ?? ""] ?? v;
    this.map = cm ? (Object.fromEntries(Object.entries({ bg1: "w:bg1", tx1: "w:t1", bg2: "w:bg2", tx2: "w:t2" }).flatMap(([k, a]) => (to(cm.a[a]) ? [[k, to(cm.a[a])]] : []))) as ColorMap) : undefined;
    const mode = findAll(this.settings, "w:compatSetting").find((c) => c.a["w:name"] === "compatibilityMode")?.a["w:val"];
    this.modern = (numOf(mode) ?? 12) >= 15;
    this.tab = tw(val(kid(this.settings, "w:defaultTabStop"))) ?? 48;
    this.footnotes = part("footnotes");
    this.endnotes = part("endnotes");
    this.readNumbering(part("numbering"));
  }

  run(give: (items: DocItem[], more: boolean) => void) {
    const ctx = this.context(this.main);
    const list = this.flat(this.body);
    // Las propiedades de una sección vienen al final de ella: se buscan antes de empezar.
    const sections: Array<{ from: number; pr: El | null }> = [];
    let from = 0;
    list.forEach((b, i) => {
      const pr = b.n === "w:p" ? kid(b, "w:pPr", "w:sectPr") : null;
      if (pr) {
        sections.push({ from, pr });
        from = i + 1;
      }
    });
    sections.push({ from, pr: kid(this.body, "w:sectPr") });
    const starts = new Map(sections.map((s, i) => [s.from, i]));
    let items: DocItem[] = [];
    let want = FIRST;
    let last: Partial<Record<string, VNode[]>>[] = [{}, {}];
    list.forEach((b, i) => {
      const si = starts.get(i);
      if (si !== undefined) {
        const s = this.section(sections[si].pr, si === 0, last);
        last = [s.head, s.foot];
        items.push({ s });
      }
      if (this.blocks > MAX_BLOCKS) return;
      this.push(items, b, list[i - 1], list[i + 1], ctx);
      if (items.length >= want && i < list.length - 1) {
        give(items, true);
        items = [];
        want = Math.min(MOST, want * 3);
      }
    });
    if (!list.length) items.push({ s: this.section(sections[0].pr, true, last) });
    if (this.blocks > MAX_BLOCKS) this.out.note("El documento es muy largo: se muestra el comienzo. Descárgalo para verlo completo.");
    if (this.ends.length) {
      items.push({ b: this.out.el("hr", { width: "33%", margin: "16px auto 8px 0", border: 0, "border-top": "1px solid #000" }, 0) });
      for (const [k, id] of this.ends.entries()) for (const b of this.note(this.endnotes, "w:endnote", id, ordinal(k + 1, "lowerRoman"))) items.push({ b });
    }
    give(items, false);
  }

  private context(part: string): Ctx {
    const rels = this.pack.rels(part);
    const ctx: Ctx = { rels, table: null, depth: 0, notes: [], draw: { out: this.out, pack: this.pack, theme: this.theme, map: this.map, rels, chartPt: 10 } };
    ctx.draw.inner = (sp) => this.boxText(sp, ctx);
    return ctx;
  }

  /** Los bloques de un contenedor, abriendo los controles de contenido y lo marcado con control de cambios. */
  private flat(e: El | null, outList: El[] = []): El[] {
    for (const k of kids(e)) {
      if (k.n === "w:p" || k.n === "w:tbl" || k.n === "m:oMathPara") outList.push(k);
      else if (k.n === "w:sdt") this.flat(kid(k, "w:sdtContent"), outList);
      else if (/^w:(customXml|ins|moveTo|smartTag)$/.test(k.n)) this.flat(k, outList);
    }
    return outList;
  }

  private push(items: DocItem[], b: El, prev: El | undefined, next: El | undefined, ctx: Ctx) {
    ctx.notes = [];
    const nodes = this.block(b, prev, next, ctx);
    const cited = ctx.notes;
    ctx.notes = [];
    nodes.forEach((n, i) => items.push({ b: n, ...(i === nodes.length - 1 && cited.length ? { n: cited.map((id) => ({ id, b: this.note(this.footnotes, "w:footnote", id, String(this.foot.get(id))) })) } : {}) }));
  }

  private block(b: El, prev: El | undefined, next: El | undefined, ctx: Ctx): VNode[] {
    this.blocks++;
    if (b.n === "w:tbl") return [this.table(b, ctx)];
    if (b.n === "m:oMathPara") return [this.out.el("div", { "text-align": "center", margin: "6px 0" }, 0, ...all(b, "m:oMath").map((m) => mathNode(m, true)))];
    return this.paragraph(b, prev, next, ctx);
  }
  private blocksOf(e: El | null, ctx: Ctx): VNode[] {
    const list = this.flat(e);
    return list.flatMap((b, i) => this.block(b, list[i - 1], list[i + 1], ctx));
  }

  // ---- estilos
  private chain(id: string | undefined, type: string): Chain {
    const key = id ?? this.byDefault[type] ?? "";
    const hit = this.chains.get(key);
    if (hit) return hit;
    const outList: Chain = [];
    const seen = new Set<string>();
    for (let k: string | undefined = key; k && !seen.has(k) && this.styles.has(k); k = val(kid(this.styles.get(k), "w:basedOn"))) {
      seen.add(k);
      outList.push(this.styles.get(k)!);
    }
    this.chains.set(key, outList);
    return outList;
  }
  private color(e: El | null, attr = "w:val", themed = "w:themeColor", tint = "w:themeTint", shade = "w:themeShade"): string | undefined {
    if (!e) return undefined;
    const t = e.a[themed];
    if (t && t !== "none") {
      const mods: El[] = [];
      const hex = (v: string) => parseInt(v, 16) / 255;
      if (e.a[tint]) mods.push({ n: "a:lumMod", a: { val: String(Math.round(hex(e.a[tint]) * 100_000)) }, c: [] }, { n: "a:lumOff", a: { val: String(Math.round((1 - hex(e.a[tint])) * 100_000)) }, c: [] });
      if (e.a[shade]) mods.push({ n: "a:lumMod", a: { val: String(Math.round(hex(e.a[shade]) * 100_000)) }, c: [] });
      const c = this.theme.color({ n: "a:schemeClr", a: { val: t }, c: mods }, this.map);
      if (c) return `#${c.hex}`;
    }
    const v = e.a[attr];
    return v && /^[0-9a-f]{6}$/i.test(v) ? `#${v.toUpperCase()}` : undefined;
  }
  private shade(e: El | null): string | undefined {
    if (!e) return undefined;
    const v = val(e);
    if (v && v !== "clear" && v !== "nil") {
      const pct = /^pct(\d+)$/.exec(v)?.[1];
      const ink = this.color(e, "w:color", "w:themeColor") ?? "#000000";
      if (v === "solid") return ink;
      if (pct && !this.color(e, "w:fill", "w:themeFill", "w:themeFillTint", "w:themeFillShade")) {
        const g = Math.round(255 - (255 - parseInt(ink.slice(1, 3), 16)) * (Number(pct) / 100)).toString(16).padStart(2, "0");
        return `#${g}${g}${g}`;
      }
    }
    return this.color(e, "w:fill", "w:themeFill", "w:themeFillTint", "w:themeFillShade");
  }
  private edge(e: El | null | undefined): string | undefined {
    const v = val(e);
    if (!e || !v || v === "nil" || v === "none") return v ? "none" : undefined;
    const w = Math.max(0.75, ((numOf(e.a["w:sz"]) ?? 4) / 8) * PT);
    const kind = /double|triple/i.test(v) ? "double" : /dot/i.test(v) && !/dash/i.test(v) ? "dotted" : /dash/i.test(v) ? "dashed" : "solid";
    return `${px(kind === "double" ? Math.max(3, w * 3) : w)} ${kind} ${this.color(e, "w:color") ?? "#000000"}`;
  }

  // ---- letra
  /** Las propiedades de la letra, de lo más propio a lo más general. */
  private runCss(chain: Chain): { css: Css; px: number; font: string; hidden: boolean } {
    const get = (n: string) => {
      for (const e of chain) {
        const k = kid(e, n);
        if (k) return k;
      }
      return null;
    };
    const on = (n: string) => {
      const e = get(n);
      return e ? flag(val(e)) : false;
    };
    const fontEl = chain.map((e) => kid(e, "w:rFonts")).find((e) => e && (e.a["w:ascii"] || e.a["w:asciiTheme"] || e.a["w:hAnsi"] || e.a["w:hAnsiTheme"]));
    const themed = fontEl?.a["w:asciiTheme"] ?? fontEl?.a["w:hAnsiTheme"];
    const font = themed ? (themed.startsWith("major") ? this.theme.major : this.theme.minor) : (fontEl?.a["w:ascii"] ?? fontEl?.a["w:hAnsi"] ?? "Times New Roman");
    const size = ((numOf(val(get("w:sz"))) ?? 20) / 2) * PT;
    const pos = val(get("w:vertAlign"));
    const u = get("w:u");
    const under = u && val(u) !== "none" ? (/double/i.test(val(u) ?? "") ? "underline double" : /wave/i.test(val(u) ?? "") ? "underline wavy" : /dot/i.test(val(u) ?? "") ? "underline dotted" : "underline") : "";
    const strike = on("w:strike") || on("w:dstrike");
    const back = HIGHLIGHT[val(get("w:highlight")) ?? ""] ?? this.shade(get("w:shd"));
    const c = get("w:color");
    const own = c && val(c) !== "auto" ? this.color(c) : undefined;
    const spacing = tw(val(get("w:spacing")));
    const raise = numOf(val(get("w:position")));
    return {
      px: size,
      font,
      hidden: on("w:vanish") ?? false,
      css: {
        "font-family": fontStack(font),
        "font-size": px(pos === "superscript" || pos === "subscript" ? size * 0.65 : size),
        "font-weight": on("w:b") ? 700 : undefined,
        "font-style": on("w:i") ? "italic" : undefined,
        "text-decoration": [under, strike && !under ? "line-through" : ""].filter(Boolean).join(" ") || undefined,
        "text-transform": on("w:caps") ? "uppercase" : undefined,
        "font-variant": on("w:smallCaps") ? "small-caps" : undefined,
        "letter-spacing": spacing ? px(spacing) : undefined,
        "vertical-align": pos === "superscript" ? "super" : pos === "subscript" ? "sub" : raise ? px((raise / 2) * PT) : undefined,
        background: back,
        // Sin color propio, la letra es negra, o blanca sobre un fondo oscuro.
        color: own ?? (back && isDark(back.slice(1)) ? "#FFFFFF" : undefined),
      },
    };
  }

  // ---- párrafos
  private paragraph(p: El, prev: El | undefined, next: El | undefined, ctx: Ctx): VNode[] {
    const { out } = this;
    const pPr = kid(p, "w:pPr");
    const id = val(kid(pPr, "w:pStyle"));
    const styles = this.chain(id, "paragraph");
    const num = this.numberOf(pPr, styles);
    const pChain: Chain = [pPr, ...(num && kid(pPr, "w:numPr") ? [num.level.pPr] : []), ...styles.flatMap((s) => [kid(s, "w:pPr"), ...(num && !kid(pPr, "w:numPr") && kid(s, "w:pPr", "w:numPr") ? [num.level.pPr] : [])]), ...(ctx.table?.p ?? []), this.baseP].filter((e): e is El => Boolean(e));
    const rChain: Chain = [...styles.map((s) => kid(s, "w:rPr")), ...(ctx.table?.r ?? []), this.baseR].filter((e): e is El => Boolean(e));
    const get = (n: string) => pChain.map((e) => kid(e, n)).find(Boolean) ?? null;
    const attr = (n: string, ...names: string[]) => {
      for (const e of pChain) {
        const k = kid(e, n);
        for (const a of names) if (k?.a[a] !== undefined) return k.a[a];
      }
      return undefined;
    };
    const on = (n: string) => (get(n) ? flag(val(get(n))) : false);
    const mark = this.runCss([kid(pPr, "w:rPr"), ...rChain].filter((e): e is El => Boolean(e)));

    // Espacio antes y después: entre dos párrafos vale el mayor, y entre los del mismo estilo se puede quitar.
    const styleOf = (e: El | undefined) => (e?.n === "w:p" ? (val(kid(e, "w:pPr", "w:pStyle")) ?? this.byDefault.paragraph) : undefined);
    const same = (e: El | undefined) => on("w:contextualSpacing") && styleOf(e) === (id ?? this.byDefault.paragraph);
    const gap = (side: "before" | "after") => (flag(attr("w:spacing", `w:${side}Autospacing`), attr("w:spacing", `w:${side}Autospacing`) !== undefined) ? 18.7 : (tw(attr("w:spacing", `w:${side}`)) ?? 0));
    const before = same(prev) ? 0 : gap("before");
    const after = same(next) ? 0 : gap("after");
    const line = numOf(attr("w:spacing", "w:line"));
    const rule = attr("w:spacing", "w:lineRule") ?? "auto";
    const single = lineOf(mark.font);
    const height = line === undefined ? Math.round(single * 1000) / 1000 : rule === "auto" ? Math.round(single * (line / 240) * 1000) / 1000 : rule === "exact" ? px(line / 15) : px(Math.max(line / 15, mark.px * single));

    const left = tw(attr("w:ind", "w:left", "w:start")) ?? 0;
    const right = tw(attr("w:ind", "w:right", "w:end")) ?? 0;
    const hanging = tw(attr("w:ind", "w:hanging"));
    const first = hanging !== undefined ? -hanging : (tw(attr("w:ind", "w:firstLine")) ?? 0);
    const jc = val(get("w:jc"));
    const bdr = get("w:pBdr");
    const twin = (e: El | undefined) => Boolean(bdr && e && JSON.stringify(kid(e, "w:pPr", "w:pBdr") ?? this.chain(styleOf(e), "paragraph").map((s) => kid(s, "w:pPr", "w:pBdr")).find(Boolean) ?? null) === JSON.stringify(bdr));
    const side = (n: string) => this.edge(kid(bdr, `w:${n}`));
    const pad = (n: string) => (side(n) && side(n) !== "none" ? px((numOf(kid(bdr, `w:${n}`)?.a["w:space"]) ?? 0) * PT) : undefined);
    const border = bdr
      ? { "border-top": twin(prev) ? side("between") : side("top"), "border-bottom": twin(next) ? undefined : side("bottom"), "border-left": side("left"), "border-right": side("right"), "padding-top": twin(prev) ? undefined : pad("top"), "padding-bottom": twin(next) ? undefined : pad("bottom"), "padding-left": pad("left"), "padding-right": pad("right") }
      : {};
    const back = this.shade(get("w:shd"));
    // Un párrafo en su propio marco (el número de página a la derecha, por ejemplo) va a un lado y lo demás sigue junto a él.
    const frame = kid(pPr, "w:framePr");
    const aside = frame?.a["w:xAlign"] ?? (frame ? ((tw(frame.a["w:x"]) ?? 0) > 250 ? "right" : "left") : undefined);

    const outline = numOf(val(get("w:outlineLvl")));
    const tag = outline !== undefined && outline < 6 ? `h${outline + 1}` : "p";
    const tabs = this.tabs(pChain);
    const attrs: VAttrs = {};
    if (on("w:keepNext")) attrs.keep = 1;
    if (on("w:keepLines")) attrs.lines = 1;
    if (on("w:pageBreakBefore")) attrs.brk = 1;
    if (before) attrs.sb = Math.round(before * 100) / 100;

    const runs = this.inline(p, rChain, ctx);
    if (runs.some((r) => hasTab(r)) || (num && num.level.suff === "tab")) attrs.tabs = `${px(this.tab)}${tabs}`;
    let label: VNode | null = null;
    if (num) {
      const m = this.runCss([num.level.rPr, kid(pPr, "w:rPr"), ...rChain].filter((e): e is El => Boolean(e)));
      const text = num.text;
      const wide = num.level.suff === "nothing" ? undefined : first < 0 ? px(-first) : undefined;
      label = out.el("span", { ...m.css, "text-decoration": undefined, display: "inline-block", "min-width": wide, "text-indent": 0, "text-align": num.level.jc === "right" ? "right" : num.level.jc === "center" ? "center" : "left", "padding-right": num.level.suff === "nothing" ? undefined : first < 0 ? undefined : "0.6em", "white-space": "pre" }, 0, num.level.suff === "space" ? `${text} ` : text);
    }
    if (!runs.length && !label) runs.push("​");
    const css: Css = {
      margin: 0,
      "margin-top": before ? px(before) : undefined,
      "margin-bottom": after ? px(after) : undefined,
      "margin-left": left ? px(left) : undefined,
      "margin-right": right ? px(right) : undefined,
      "text-indent": first ? px(first) : undefined,
      "text-align": jc === "center" ? "center" : jc === "right" || jc === "end" ? "right" : jc === "both" || jc === "distribute" ? "justify" : undefined,
      "line-height": height,
      "font-size": px(mark.px),
      "font-family": fontStack(mark.font),
      "font-weight": tag === "p" ? undefined : 400,
      background: back,
      color: back && isDark(back.slice(1)) ? "#FFFFFF" : undefined,
      float: aside === "right" || aside === "outside" ? "right" : aside === "left" || aside === "inside" ? "left" : undefined,
      width: aside === "center" ? "fit-content" : frame?.a["w:w"] ? px(tw(frame.a["w:w"]) ?? 0) : undefined,
      ...(aside === "center" ? { "margin-left": "auto", "margin-right": "auto" } : {}),
      ...border,
    };
    const node = out.el(tag, css, Object.keys(attrs).length ? attrs : 0, ...(label ? [label] : []), ...runs);
    return [node];
  }

  /** Las tabulaciones propias, en orden: «|izquierda:120:», «|right:600:dot». */
  private tabs(chain: Chain): string {
    const stops = new Map<number, string>();
    for (const e of [...chain].reverse())
      for (const t of all(kid(e, "w:tabs"), "w:tab")) {
        const at = Math.round((tw(t.a["w:pos"]) ?? 0) * 10) / 10;
        if (val(t) === "clear") stops.delete(at);
        else if (val(t) !== "bar") stops.set(at, `${val(t) === "start" ? "left" : val(t) === "end" ? "right" : val(t)}:${at}:${t.a["w:leader"] ?? ""}`);
      }
    return [...stops.entries()].sort((a, b) => a[0] - b[0]).map(([, s]) => `|${s}`).join("");
  }

  /** Lo que va dentro de un párrafo: tramos de texto, enlaces, campos, dibujos y notas. */
  private inline(p: El, base: Chain, ctx: Ctx): VNode[] {
    const { out } = this;
    const fields: Array<{ code: string; result: boolean; done: boolean }> = [];
    const walk = (e: El, deco: Css | null): VNode[] =>
      kids(e).flatMap((k): VNode[] => {
        switch (k.n) {
          case "w:r":
            return run(k, deco);
          case "w:hyperlink": {
            const href = safeLink(ctx.rels.get(k.a["r:id"] ?? "")?.target);
            const to = k.a["w:anchor"];
            const inner = walk(k, deco);
            return href ? [out.el("a", null, { href }, ...inner)] : to ? [out.el("a", null, { to }, ...inner)] : inner;
          }
          case "w:fldSimple": {
            const f = pageField(k.a["w:instr"] ?? "");
            return f ? [out.el("span", this.runCss([kid(k, "w:r", "w:rPr"), ...base].filter((x): x is El => Boolean(x))).css, { f }, "1")] : walk(k, deco);
          }
          case "w:ins":
          case "w:moveTo":
            return walk(k, { color: "#B3261E", "text-decoration": "underline" });
          case "w:del":
          case "w:moveFrom":
            return walk(k, { color: "#B3261E", "text-decoration": "line-through" });
          case "w:sdt":
            return walk(kid(k, "w:sdtContent") ?? k, deco);
          case "w:smartTag":
          case "w:customXml":
            return walk(k, deco);
          case "w:bookmarkStart":
            return /^_(GoBack|Hlk)/.test(k.a["w:name"] ?? "_GoBack") ? [] : [["span", -1, { at: k.a["w:name"] }]];
          case "m:oMath":
            return [mathNode(k, false)];
          case "m:oMathPara":
            return all(k, "m:oMath").map((m) => mathNode(m, true));
          case "mc:AlternateContent":
            return walk(choose(k), deco);
          default:
            return [];
        }
      });

    const run = (r: El, deco: Css | null): VNode[] => {
      const rPr = kid(r, "w:rPr");
      const charStyle = val(kid(rPr, "w:rStyle"));
      const chain = [rPr, ...(charStyle ? this.chain(charStyle, "character").map((s) => kid(s, "w:rPr")) : []), ...base].filter((e): e is El => Boolean(e));
      const s = this.runCss(chain);
      const css: Css = deco ? { ...s.css, ...deco } : s.css;
      const nodes: VNode[] = [];
      let text = "";
      const flush = () => {
        if (text) nodes.push(out.el("span", css, 0, text));
        text = "";
      };
      for (const k of kids(r)) {
        const f = fields[fields.length - 1];
        if (k.n === "w:fldChar") {
          const t = k.a["w:fldCharType"];
          if (t === "begin") fields.push({ code: "", result: false, done: false });
          else if (t === "separate" && f) f.result = true;
          else if (t === "end" && f) {
            fields.pop();
            const kind = pageField(f.code);
            if (kind && !f.done) nodes.push(out.el("span", css, { f: kind }, "1"));
          }
          continue;
        }
        if (k.n === "w:instrText") {
          if (f && !f.result) f.code += textOf(k);
          continue;
        }
        if (f && !f.result) continue;
        const kind = f && pageField(f.code);
        if (kind) {
          // El número que quedó guardado se cambia por el de aquí, una sola vez.
          if (!f.done && k.n === "w:t") {
            nodes.push(out.el("span", css, { f: kind }, "1"));
            f.done = true;
          }
          continue;
        }
        if (s.hidden) continue;
        switch (k.n) {
          case "w:t":
          case "w:delText":
            text += textOf(k).replace(/\n/g, " ");
            break;
          case "w:tab":
          case "w:ptab":
            flush();
            nodes.push(out.el("span", { ...css, display: "inline-block" }, { tab: k.n === "w:ptab" ? (k.a["w:alignment"] ?? "left") : 1 }));
            break;
          case "w:br":
          case "w:cr": {
            flush();
            const t = k.a["w:type"];
            nodes.push(t === "page" ? ["span", -1, { pg: 1 }] : t === "column" ? ["span", -1, { col: 1 }] : ["br", -1, 0]);
            break;
          }
          case "w:noBreakHyphen":
            text += "‑";
            break;
          case "w:softHyphen":
            text += "­";
            break;
          case "w:sym": {
            flush();
            const code = parseInt(k.a["w:char"] ?? "", 16);
            if (code) nodes.push(out.el("span", { ...css, "font-family": undefined }, 0, bulletOf(String.fromCodePoint(code), k.a["w:font"])));
            break;
          }
          case "w:footnoteReference":
          case "w:endnoteReference": {
            flush();
            const id = k.a["w:id"] ?? "";
            const end = k.n === "w:endnoteReference";
            if (end) this.ends.push(id);
            else {
              if (!this.foot.has(id)) this.foot.set(id, this.foot.size + 1);
              ctx.notes.push(id);
            }
            nodes.push(out.el("sup", { ...css, "font-size": px(s.px * 0.65), "line-height": 0 }, { fn: id }, end ? ordinal(this.ends.length, "lowerRoman") : String(this.foot.get(id))));
            break;
          }
          case "w:drawing":
            flush();
            nodes.push(...this.drawing(k, ctx));
            break;
          case "w:pict":
          case "w:object":
            flush();
            nodes.push(...this.vml(k, ctx));
            break;
          case "mc:AlternateContent": {
            flush();
            for (const c of kids(choose(k))) {
              if (c.n === "w:drawing") nodes.push(...this.drawing(c, ctx));
              else if (c.n === "w:pict") nodes.push(...this.vml(c, ctx));
            }
            break;
          }
        }
      }
      flush();
      return nodes;
    };
    return walk(p, null);
  }

  // ---- numeración
  private readNumbering(root: El | null) {
    const abs = new Map(all(root, "w:abstractNum").map((a) => [a.a["w:abstractNumId"], a]));
    const level = (l: El): [number, Level] => [
      numOf(l.a["w:ilvl"]) ?? 0,
      { fmt: val(kid(l, "w:numFmt")) ?? "decimal", text: val(kid(l, "w:lvlText")) ?? "", start: numOf(val(kid(l, "w:start"))) ?? 1, suff: val(kid(l, "w:suff")) ?? "tab", jc: val(kid(l, "w:lvlJc")) ?? "left", pPr: kid(l, "w:pPr"), rPr: kid(l, "w:rPr") },
    ];
    for (const n of all(root, "w:num")) {
      let key = val(kid(n, "w:abstractNumId")) ?? "";
      const linked = val(kid(abs.get(key), "w:numStyleLink"));
      if (linked) {
        // Una lista definida por un estilo: sus niveles están en la numeración de ese estilo.
        const via = val(kid(this.styles.get(linked), "w:pPr", "w:numPr", "w:numId"));
        const real = all(root, "w:num").find((x) => x.a["w:numId"] === via);
        key = val(kid(real, "w:abstractNumId")) ?? key;
      }
      const levels = new Map(all(abs.get(key), "w:lvl").map(level));
      let own = key;
      for (const o of all(n, "w:lvlOverride")) {
        const i = numOf(o.a["w:ilvl"]) ?? 0;
        const l = kid(o, "w:lvl");
        if (l) levels.set(...level(l));
        const startAt = numOf(val(kid(o, "w:startOverride")));
        if (startAt !== undefined && levels.has(i)) {
          levels.set(i, { ...levels.get(i)!, start: startAt });
          own = `${key}#${n.a["w:numId"]}`; // vuelve a empezar: lleva su propia cuenta
        }
      }
      this.nums.set(n.a["w:numId"] ?? "", { abs: own, levels });
    }
  }
  private numberOf(pPr: El | null, styles: Chain): { text: string; level: Level } | null {
    const holders = [pPr, ...styles.map((s) => kid(s, "w:pPr"))];
    const numId = holders.map((h) => val(kid(h, "w:numPr", "w:numId"))).find((v) => v !== undefined);
    if (!numId || numId === "0") return null;
    const num = this.nums.get(numId);
    const i = numOf(holders.map((h) => val(kid(h, "w:numPr", "w:ilvl"))).find((v) => v !== undefined)) ?? 0;
    const level = num?.levels.get(i);
    if (!num || !level) return null;
    const count = this.counters.get(num.abs) ?? [];
    this.counters.set(num.abs, count);
    count.length = Math.min(count.length, i + 1);
    for (let k = 0; k < i; k++) count[k] ??= num.levels.get(k)?.start ?? 1;
    count[i] = count[i] === undefined ? level.start : count[i] + 1;
    if (level.fmt === "bullet") return { text: bulletOf(level.text, kid(level.rPr, "w:rFonts")?.a["w:ascii"]), level };
    const text = level.text.replace(/%(\d)/g, (_, n: string) => ordinal(count[Number(n) - 1] ?? 1, num.levels.get(Number(n) - 1)?.fmt ?? "decimal"));
    return { text, level };
  }

  private note(part: El | null, tag: string, id: string, label: string): VNode[] {
    const n = all(part, tag).find((e) => e.a["w:id"] === id);
    const path = this.pack.related(this.main, tag === "w:footnote" ? "footnotes" : "endnotes");
    if (!n || !path) return [];
    const nodes = this.blocksOf(n, this.context(path));
    const first = nodes[0];
    if (Array.isArray(first)) nodes[0] = [first[0], first[1], first[2], this.out.el("sup", { "line-height": 0, "font-size": "0.65em" }, 0, label), ...(first.slice(3) as VNode[])] as VElem;
    return nodes;
  }

  // ---- secciones
  private section(pr: El | null, isFirst: boolean, last: Partial<Record<string, VNode[]>>[]): DocSection {
    const [size, mar, cols] = [kid(pr, "w:pgSz"), kid(pr, "w:pgMar"), kid(pr, "w:cols")];
    const m = (k: string, def: number) => Math.abs(tw(mar?.a[`w:${k}`]) ?? def);
    const type = val(kid(pr, "w:type")) ?? "nextPage";
    const part = (kind: "w:headerReference" | "w:footerReference", before: Partial<Record<string, VNode[]>>) => {
      const got: Partial<Record<"first" | "even" | "default", VNode[]>> = { ...before };
      for (const r of all(pr, kind)) {
        const rel = this.pack.rels(this.main).get(r.a["r:id"] ?? "");
        const root = rel && !rel.external ? this.pack.xml(rel.target) : null;
        if (root) got[(r.a["w:type"] as "default") ?? "default"] = this.blocksOf(root, this.context(rel!.target));
      }
      return got;
    };
    const borders = kid(pr, "w:pgBorders");
    const background = flag(val(kid(this.settings, "w:displayBackgroundShape")), Boolean(kid(this.settings, "w:displayBackgroundShape"))) ? kid(this.pack.xml(this.main), "w:background") : null;
    const num = kid(pr, "w:pgNumType");
    const edge = borders && kids(borders).map((b) => this.edge(b)).find((e) => e && e !== "none");
    return {
      w: tw(size?.a["w:w"]) ?? 816,
      h: tw(size?.a["w:h"]) ?? 1056,
      m: [m("top", 96), m("right", 96), m("bottom", 96), m("left", 96) + (tw(mar?.a["w:gutter"]) ?? 0)],
      header: m("header", 48),
      footer: m("footer", 48),
      cols: Math.max(1, Math.min(8, numOf(cols?.a["w:num"]) ?? 1)),
      gap: tw(cols?.a["w:space"]) ?? 48,
      ...(flag(cols?.a["w:sep"], cols?.a["w:sep"] !== undefined) ? { colLine: true } : {}),
      ...(!isFirst && type === "continuous" ? { flow: true } : {}),
      ...(type === "evenPage" ? { parity: "even" as const } : type === "oddPage" ? { parity: "odd" as const } : {}),
      head: part("w:headerReference", last[0]),
      foot: part("w:footerReference", last[1]),
      ...(kid(pr, "w:titlePg") && flag(val(kid(pr, "w:titlePg"))) ? { first: true } : {}),
      ...(kid(this.settings, "w:evenAndOddHeaders") && flag(val(kid(this.settings, "w:evenAndOddHeaders"))) ? { evenOdd: true } : {}),
      ...(numOf(num?.a["w:start"]) !== undefined ? { start: numOf(num?.a["w:start"]) } : {}),
      ...(num?.a["w:fmt"] ? { numFmt: num.a["w:fmt"] } : {}),
      ...(background && this.color(background, "w:color") ? { background: this.color(background, "w:color") } : {}),
      ...(edge ? { borders: edge } : {}),
    };
  }

  // ---- tablas
  private table(t: El, ctx: Ctx): VNode {
    const { out } = this;
    if (ctx.depth > 12) return "";
    const pr = kid(t, "w:tblPr");
    const styles = this.chain(val(kid(pr, "w:tblStyle")), "table");
    const prs = [pr, ...styles.map((s) => kid(s, "w:tblPr"))].filter((e): e is El => Boolean(e));
    const get = (n: string) => prs.map((e) => kid(e, n)).find(Boolean) ?? null;
    const look = kid(pr, "w:tblLook");
    const bits = parseInt(val(look) ?? "04A0", 16);
    const uses = (a: string, bit: number) => (look?.a[`w:${a}`] !== undefined ? Boolean(flag(look.a[`w:${a}`])) : Boolean(bits & bit));
    const has = { firstRow: uses("firstRow", 0x20), lastRow: uses("lastRow", 0x40), firstCol: uses("firstColumn", 0x80), lastCol: uses("lastColumn", 0x100), bandH: !uses("noHBand", 0x200), bandV: !uses("noVBand", 0x400) };
    const band = numOf(val(get("w:tblStyleRowBandSize"))) ?? 1;
    const rows = kids(t).flatMap((k) => (k.n === "w:tr" ? [k] : k.n === "w:sdt" ? all(kid(k, "w:sdtContent"), "w:tr") : /^w:(ins|moveTo)$/.test(k.n) ? all(k, "w:tr") : []));
    const cellsOf = (r: El) => kids(r).flatMap((k) => (k.n === "w:tc" ? [k] : k.n === "w:sdt" ? all(kid(k, "w:sdtContent"), "w:tc") : []));
    let grid = all(kid(t, "w:tblGrid"), "w:gridCol").map((c) => tw(c.a["w:w"]) ?? 0);
    // Cada celda con la columna en la que empieza y cuántas filas ocupa.
    type Cell = { c: El; pr: El | null; at: number; span: number; rows: number; skip: boolean };
    const laid: Cell[][] = rows.map((r) => {
      let at = numOf(val(kid(r, "w:trPr", "w:gridBefore"))) ?? 0;
      return cellsOf(r).map((c) => {
        const cp = kid(c, "w:tcPr");
        const span = Math.max(1, Math.min(200, numOf(val(kid(cp, "w:gridSpan"))) ?? 1));
        const v = kid(cp, "w:vMerge");
        const cell = { c, pr: cp, at, span, rows: 1, skip: Boolean(v) && val(v) !== "restart" };
        at += span;
        return cell;
      });
    });
    const open = new Map<number, Cell>();
    laid.forEach((r) => {
      for (const c of r) {
        if (c.skip && open.has(c.at)) open.get(c.at)!.rows++;
        else {
          c.skip = false;
          if (kid(c.pr, "w:vMerge")) open.set(c.at, c);
          else open.delete(c.at);
        }
      }
    });
    const nCols = Math.max(grid.length, ...laid.map((r) => (r.length ? r[r.length - 1].at + r[r.length - 1].span : 0)));
    if (!grid.some((w) => w > 1)) {
      const r = laid.find((x) => x.length === nCols) ?? laid[0] ?? [];
      grid = r.flatMap((c) => Array.from({ length: c.span }, () => (tw(kid(c.pr, "w:tcW")?.a["w:type"] === "dxa" ? kid(c.pr, "w:tcW")?.a["w:w"] : undefined) ?? 0) / c.span));
    }
    const total = grid.reduce((a, b) => a + b, 0);
    const margin = (side: string, own: El | null) => {
      const names = side === "left" ? ["w:left", "w:start"] : side === "right" ? ["w:right", "w:end"] : [`w:${side}`];
      for (const h of [kid(own, "w:tcMar"), ...prs.map((p) => kid(p, "w:tblCellMar"))]) for (const n of names) if (kid(h, n)) return tw(kid(h, n)!.a["w:w"]) ?? 0;
      return side === "left" || side === "right" ? 7.2 : 0;
    };
    const tblBorders = prs.map((p) => kid(p, "w:tblBorders"));

    const body = laid.map((r, ri): VNode => {
      const trPr = kid(rows[ri], "w:trPr");
      const h = kid(trPr, "w:trHeight");
      const exact = h?.a["w:hRule"] === "exact";
      const tds = r.flatMap((c, ci): VNode[] => {
        if (c.skip) return [];
        const lastR = ri + c.rows >= rows.length;
        const lastC = c.at + c.span >= nCols;
        const conds: string[] = [];
        const r0 = ri - (has.firstRow ? 1 : 0);
        if (has.firstRow && ri === 0 && has.firstCol && ci === 0) conds.push("nwCell");
        if (has.firstRow && ri === 0 && has.lastCol && lastC) conds.push("neCell");
        if (has.lastRow && lastR && has.firstCol && ci === 0) conds.push("swCell");
        if (has.lastRow && lastR && has.lastCol && lastC) conds.push("seCell");
        if (has.firstRow && ri === 0) conds.push("firstRow");
        if (has.lastRow && lastR && rows.length > 1) conds.push("lastRow");
        if (has.firstCol && ci === 0) conds.push("firstCol");
        if (has.lastCol && lastC) conds.push("lastCol");
        if (has.bandH && r0 >= 0) conds.push(Math.floor(r0 / band) % 2 ? "band2Horz" : "band1Horz");
        if (has.bandV) conds.push((c.at - (has.firstCol ? 1 : 0)) % 2 ? "band2Vert" : "band1Vert");
        const look_ = styles.flatMap((s) => conds.flatMap((k) => all(s, "w:tblStylePr").find((x) => x.a["w:type"] === k) ?? []).concat(s));
        const find_ = (...path: string[]) => look_.map((s) => kid(s, ...path)).find(Boolean) ?? null;
        const edge = (side: string, inner: string, outside: boolean): string | undefined => {
          const own = kid(c.pr, "w:tcBorders", `w:${side}`);
          if (own) return this.edge(own);
          // Primero la celda según el estilo; si no, el borde de la tabla (el de afuera en la orilla, el de adentro en medio).
          for (const s of look_) {
            const b = kid(s, "w:tcPr", "w:tcBorders");
            const e = kid(b, `w:${side}`) ?? (outside ? null : kid(b, `w:${inner}`));
            if (e) return this.edge(e);
          }
          for (const b of tblBorders) {
            const e = kid(b, `w:${outside ? side : inner}`);
            if (e) return this.edge(e);
          }
          return undefined;
        };
        const va = val(kid(c.pr, "w:vAlign") ?? find_("w:tcPr", "w:vAlign"));
        const dir = val(kid(c.pr, "w:textDirection"));
        const back = this.shade(kid(c.pr, "w:shd")) ?? this.shade(find_("w:tcPr", "w:shd"));
        const sub: Ctx = { ...ctx, depth: ctx.depth + 1, table: { p: look_.flatMap((s) => kid(s, "w:pPr") ?? []), r: look_.flatMap((s) => kid(s, "w:rPr") ?? []) } };
        sub.draw = { ...ctx.draw, inner: (sp) => this.boxText(sp, sub) };
        const inside = this.blocksOf(c.c, sub);
        const height = tw(val(h)) ?? 0;
        return [
          out.el(
            "td",
            {
              padding: `${px(margin("top", c.pr))} ${px(margin("right", c.pr))} ${px(margin("bottom", c.pr))} ${px(margin("left", c.pr))}`,
              "vertical-align": va === "center" ? "middle" : va === "bottom" ? "bottom" : "top",
              background: back,
              color: back && isDark(back.slice(1)) ? "#FFFFFF" : undefined,
              "border-top": edge("top", "insideH", ri === 0),
              "border-bottom": edge("bottom", "insideH", lastR),
              "border-left": edge("left", "insideV", c.at === 0),
              "border-right": edge("right", "insideV", lastC),
              "writing-mode": dir === "tbRl" || dir === "btLr" ? "vertical-rl" : undefined,
              "white-space": kid(c.pr, "w:noWrap") ? "nowrap" : undefined,
            },
            { ...(c.span > 1 ? { colspan: c.span } : {}), ...(c.rows > 1 ? { rowspan: c.rows } : {}) },
            ...(exact && c.rows === 1 ? [out.el("div", { "max-height": px(height), overflow: "hidden" }, 0, ...inside)] : dir === "btLr" ? [out.el("div", { transform: "rotate(180deg)" }, 0, ...inside)] : inside),
          ),
        ];
      });
      const before = numOf(val(kid(trPr, "w:gridBefore")));
      return out.el("tr", { height: h ? px(tw(val(h)) ?? 0) : undefined }, { ...(kid(trPr, "w:tblHeader") && flag(val(kid(trPr, "w:tblHeader"))) ? { hd: 1 } : {}), ...(kid(trPr, "w:cantSplit") ? { whole: 1 } : {}) }, ...(before ? [out.el("td", null, { colspan: before })] : []), ...tds);
    });

    const jc = val(get("w:jc"));
    const float = kid(pr, "w:tblpPr");
    const ind = tw(get("w:tblInd")?.a["w:w"]) ?? 0;
    const shift = this.modern || ctx.depth ? 0 : -margin("left", null);
    const full = get("w:tblW")?.a["w:type"] === "pct" ? (numOf(get("w:tblW")!.a["w:w"]?.replace("%", "")) ?? 5000) / (get("w:tblW")!.a["w:w"]?.includes("%") ? 1 : 50) : 0;
    return out.el(
      "table",
      {
        "border-collapse": "collapse",
        "table-layout": total ? "fixed" : undefined,
        width: total ? px(total) : full ? `${full}%` : undefined,
        "max-width": ctx.depth ? "100%" : undefined,
        "margin-left": jc === "center" || jc === "right" || jc === "end" ? "auto" : ind + shift ? px(ind + shift) : undefined,
        "margin-right": jc === "center" ? "auto" : undefined,
        float: float && (float.a["w:tblpXSpec"] === "right" || (tw(float.a["w:tblpX"]) ?? 0) > 300) ? "right" : undefined,
      },
      0,
      ...(total ? [out.el("colgroup", null, 0, ...grid.map((w) => out.el("col", { width: px(w) }, 0)))] : []),
      out.el("tbody", null, 0, ...body),
    );
  }

  // ---- dibujos
  private boxText(sp: El, ctx: Ctx): VNode[] | null {
    const content = find(kids(sp).find((k) => k.n === "wps:txbx") ?? null, "w:txbxContent");
    if (!content) return null;
    const bp = kid(sp, "wps:bodyPr");
    const inset = (k: string, def: number) => px(bp?.a[k] !== undefined ? emu(bp.a[k]) : def);
    const anchor = bp?.a.anchor;
    return [
      this.out.el(
        "div",
        { position: "absolute", inset: 0, "box-sizing": "border-box", padding: `${inset("tIns", 4.8)} ${inset("rIns", 9.6)} ${inset("bIns", 4.8)} ${inset("lIns", 9.6)}`, display: "flex", "flex-direction": "column", "justify-content": anchor === "ctr" ? "safe center" : anchor === "b" ? "flex-end" : undefined, "writing-mode": /vert/i.test(bp?.a.vert ?? "") ? "vertical-rl" : undefined },
        0,
        this.out.el("div", null, 0, ...this.blocksOf(content, { ...ctx, table: null, depth: ctx.depth + 1 })),
      ),
    ];
  }

  private drawing(e: El, ctx: Ctx): VNode[] {
    const { out } = this;
    const box = kid(e, "wp:inline") ?? kid(e, "wp:anchor");
    if (!box || ctx.depth > 16) return [];
    const ext = kid(box, "wp:extent");
    const [w, h] = [emu(ext?.a.cx), emu(ext?.a.cy)];
    if (!w && !h) return [];
    const data = kid(box, "a:graphic", "a:graphicData");
    const at: Box = { x: 0, y: 0, w, h, rot: 0, flipH: false, flipV: false };
    const alt = kid(box, "wp:docPr")?.a.descr;
    const d = ctx.draw;
    const each = (k: El, p: Place, q: Draw, b?: Box): VNode | null => {
      const own = (n: string) => {
        const x = kid(k, n, "a:xfrm");
        return b ? { ...b, rot: (numOf(x?.a.rot) ?? 0) / 60_000, flipH: x?.a.flipH === "1", flipV: x?.a.flipV === "1" } : undefined;
      };
      if (k.n === "wps:wsp") return shape(k, p, q, { box: own("wps:spPr") });
      if (k.n === "pic:pic") return picture(k, p, q, own("pic:spPr"));
      if (k.n === "wpg:wgp" || k.n === "wpg:grpSp") return group(k, p, q, each, b ? own("wpg:grpSpPr") : undefined);
      if (k.n === "wpg:graphicFrame") return graphic(k, emu(find(k, "a:ext")?.a.cx), emu(find(k, "a:ext")?.a.cy), q);
      if (k.n === "wpc:wpc") return out.el("div", null, 0, ...gather(kids(k), (c) => each(c, HERE, q)));
      return null;
    };
    const first = kids(data)[0];
    let node = first ? each(first, HERE, d, at) : null;
    node ??= graphic(data, w, h, d);
    if (!node) return [];
    if (alt && Array.isArray(node) && node[0] === "div" && !node[2]) node[2] = { "aria-label": alt, role: "group" };
    const size = { width: px(w), height: px(h) };
    if (box.n === "wp:inline") return [out.el("span", { display: "inline-block", position: "relative", "vertical-align": "bottom", "text-indent": 0, "line-height": "normal", ...size }, 0, node)];

    // Con lugar propio: al lado del texto, en su propia franja, o suelto encima o detrás.
    const pos = (n: string) => {
      const p = kid(box, n);
      return { from: p?.a.relativeFrom ?? "column", align: textOf(kid(p, "wp:align")).trim(), off: emu(textOf(kid(p, "wp:posOffset")) || undefined) };
    };
    const [ph, pv] = [pos("wp:positionH"), pos("wp:positionV")];
    const dist = (k: string) => emu(box.a[k] ?? "0");
    const wrap = kids(box).find((k) => /^wp:wrap/.test(k.n))?.n ?? "wp:wrapNone";
    const onPage = /page|margin/i.test(pv.from) && wrap !== "wp:wrapTopAndBottom";
    if (wrap === "wp:wrapTopAndBottom") return [out.el("span", { display: "block", position: "relative", "text-indent": 0, "line-height": "normal", ...size, "margin-left": ph.align === "center" ? "auto" : ph.align === "right" ? "auto" : px(ph.off), "margin-right": ph.align === "center" ? "auto" : undefined, "margin-top": px(dist("distT")), "margin-bottom": px(dist("distB")), clear: "both" }, 0, node)];
    if (wrap !== "wp:wrapNone" && !onPage && w < 560 && pv.off > -24) {
      const right = ph.align === "right" || (!ph.align && ph.off > 200);
      return [out.el("span", { float: right ? "right" : "left", position: "relative", "text-indent": 0, "line-height": "normal", ...size, "margin-left": right ? px(dist("distL")) : !ph.align && ph.off > 0 ? px(ph.off) : undefined, "margin-right": right ? undefined : px(dist("distR")), "margin-top": pv.off > 0 ? px(pv.off) : undefined, "margin-bottom": px(dist("distB")) }, 0, node)];
    }
    return [out.el("span", { position: "absolute", display: "block", "text-indent": 0, "line-height": "normal", "text-align": "left", ...size, "z-index": flag(box.a.behindDoc, box.a.behindDoc !== undefined) ? -1 : 1 }, { ax: ph.align || Math.round(ph.off), ay: pv.align || Math.round(pv.off), rx: ph.from, ry: pv.from, aw: Math.round(w), ah: Math.round(h) }, node)];
  }

  /** Dibujos del formato anterior (VML): imágenes, cuadros de texto y líneas horizontales. */
  private vml(e: El, ctx: Ctx): VNode[] {
    const { out } = this;
    const outList: VNode[] = [];
    for (const s of kids(e)) {
      if (!/^v:(shape|rect|roundrect|oval|line)$/.test(s.n)) continue;
      const style = Object.fromEntries((s.a.style ?? "").split(";").map((x) => x.split(":").map((y) => y.trim())));
      const size = (v: string | undefined) => {
        const m = /^(-?[\d.]+)(pt|in|px|cm|mm)?$/.exec(v ?? "");
        return m ? Number(m[1]) * ({ pt: PT, in: 96, px: 1, cm: 37.8, mm: 3.78 }[m[2] ?? "px"] ?? 1) : 0;
      };
      if (s.a["o:hr"] === "t") {
        outList.push(out.el("span", { display: "block", height: px(Math.max(1, size(style.height))), background: "#A0A0A0" }, 0));
        continue;
      }
      const [w, h] = [size(style.width), size(style.height)];
      const img = kid(s, "v:imagedata");
      const rel = img && ctx.rels.get(img.a["r:id"] ?? "");
      const m = rel && !rel.external ? out.image(this.pack, rel.target) : null;
      const text = find(s, "w:txbxContent");
      const css: Css = { display: "inline-block", position: "relative", "vertical-align": "bottom", "text-indent": 0, width: w ? px(w) : undefined, height: h ? px(h) : undefined };
      if (m) outList.push(out.el("span", css, 0, out.el("img", { width: "100%", height: "100%" }, { m, alt: img?.a["o:title"] ?? "" })));
      else if (text) outList.push(out.el("span", { ...css, height: undefined, "min-height": h ? px(h) : undefined, border: s.a.stroked === "f" ? undefined : "1px solid #000", padding: "4.8px 9.6px", "box-sizing": "border-box" }, 0, ...this.blocksOf(text, { ...ctx, table: null, depth: ctx.depth + 1 })));
      else if (img && w) outList.push(out.el("span", { ...css, background: "#EEF0F3", border: "1px dashed #9AA3AF", "box-sizing": "border-box" }, { role: "img", "aria-label": "Imagen que no se puede mostrar" }));
    }
    return outList;
  }
}

/** El campo que solo se sabe al repartir: el número de la página o cuántas hay. */
function pageField(code: string): string | null {
  const word = /^\s*(\w+)/.exec(code)?.[1].toUpperCase();
  return word === "PAGE" ? "page" : word === "NUMPAGES" ? "pages" : word === "SECTIONPAGES" ? "pages" : null;
}
/** De un contenido con alternativa, la que se sabe dibujar. */
function choose(e: El): El {
  const c = all(e, "mc:Choice").find((x) => /\b(wps|wpg|wpc)\b/.test(x.a.Requires ?? ""));
  return c ?? kid(e, "mc:Fallback") ?? kid(e, "mc:Choice") ?? e;
}
function hasTab(n: VNode): boolean {
  if (typeof n === "string") return false;
  if (n[2] && "tab" in n[2]) return true;
  return (n.slice(3) as VNode[]).some(hasTab);
}
