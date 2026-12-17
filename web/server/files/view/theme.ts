/** Colores y fuentes del tema de Office, con sus transformaciones (más claro, más oscuro, transparencia). */
import { kid, kids, numOf, type El } from "./dom.ts";

export type Color = { hex: string; a: number };
export type ColorMap = Record<string, string>;

const DEFAULTS: Record<string, string> = { dk1: "000000", lt1: "FFFFFF", dk2: "44546A", lt2: "E7E6E6", accent1: "4472C4", accent2: "ED7D31", accent3: "A5A5A5", accent4: "FFC000", accent5: "5B9BD5", accent6: "70AD47", hlink: "0563C1", folHlink: "954F72" };
/** Cómo llaman Word, Excel y PowerPoint a los mismos colores. */
const ALIAS: ColorMap = { tx1: "dk1", bg1: "lt1", tx2: "dk2", bg2: "lt2", text1: "dk1", background1: "lt1", text2: "dk2", background2: "lt2", dark1: "dk1", light1: "lt1", dark2: "dk2", light2: "lt2", hyperlink: "hlink", followedHyperlink: "folHlink" };
const PRESET: Record<string, string> = { black: "000000", white: "FFFFFF", red: "FF0000", green: "008000", blue: "0000FF", yellow: "FFFF00", cyan: "00FFFF", magenta: "FF00FF", gray: "808080", grey: "808080", darkGray: "A9A9A9", dkGray: "A9A9A9", lightGray: "D3D3D3", ltGray: "D3D3D3", orange: "FFA500", purple: "800080", navy: "000080", maroon: "800000", olive: "808000", teal: "008080", silver: "C0C0C0", lime: "00FF00", brown: "A52A2A", pink: "FFC0CB", gold: "FFD700", darkRed: "8B0000", darkBlue: "00008B", darkGreen: "006400", lightBlue: "ADD8E6", lightGreen: "90EE90" };

const clamp = (n: number, hi = 1) => Math.min(hi, Math.max(0, n));
type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
const toHex = (r: number, g: number, b: number) => [r, g, b].map((v) => Math.round(clamp(v, 255)).toString(16).padStart(2, "0")).join("").toUpperCase();

export function toHsl(hex: string): Rgb {
  const [r, g, b] = rgb(hex).map((v) => v / 255);
  const [mx, mn] = [Math.max(r, g, b), Math.min(r, g, b)];
  const l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn;
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
export function fromHsl(h: number, s: number, l: number): string {
  if (!s) return toHex(l * 255, l * 255, l * 255);
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    const x = ((t % 1) + 1) % 1;
    return x < 1 / 6 ? p + (q - p) * 6 * x : x < 1 / 2 ? q : x < 2 / 3 ? p + (q - p) * (2 / 3 - x) * 6 : p;
  };
  return toHex(f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255);
}
/** El «tint» de Excel: hacia blanco si es positivo, hacia negro si es negativo. */
export function tintOf(hex: string, tint: number): string {
  if (!tint) return hex;
  const [h, s, l] = toHsl(hex);
  return fromHsl(h, s, clamp(tint < 0 ? l * (1 + tint) : l * (1 - tint) + tint));
}
export const isDark = (hex: string) => {
  const [r, g, b] = rgb(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b < 140;
};
/** Un punto entre dos colores (escalas de color). */
export const between = (a: string, b: string, t: number) => {
  const [x, y] = [rgb(a), rgb(b)];
  return toHex(...(x.map((v, i) => v + (y[i] - v) * clamp(t)) as Rgb));
};
export const cssColor = (c: Color | null | undefined): string | undefined => {
  if (!c) return undefined;
  if (c.a >= 0.999) return `#${c.hex}`;
  return `rgba(${rgb(c.hex).join(",")},${Math.round(c.a * 1000) / 1000})`;
};

const COLOR = /^a:(srgbClr|schemeClr|sysClr|prstClr|hslClr|scrgbClr)$/;

export class Theme {
  readonly colors: Record<string, string> = { ...DEFAULTS };
  major = "Calibri Light";
  minor = "Calibri";
  readonly fills: El[];
  readonly backs: El[];
  readonly lines: El[];
  constructor(root: El | null) {
    const el = kid(root, "a:themeElements");
    for (const c of kids(kid(el, "a:clrScheme"))) {
      const v = kids(c)[0];
      const hex = v?.n === "a:sysClr" ? v.a.lastClr : v?.a.val;
      if (hex && /^[0-9a-f]{6}$/i.test(hex)) this.colors[c.n.slice(2)] = hex.toUpperCase();
    }
    const face = (k: string) => kid(el, "a:fontScheme", k, "a:latin")?.a.typeface;
    this.major = face("a:majorFont") || this.major;
    this.minor = face("a:minorFont") || this.minor;
    const f = kid(el, "a:fmtScheme");
    this.fills = kids(kid(f, "a:fillStyleLst"));
    this.backs = kids(kid(f, "a:bgFillStyleLst"));
    this.lines = kids(kid(f, "a:lnStyleLst"));
  }
  font(name: string | undefined): string | undefined {
    if (!name) return undefined;
    if (name.startsWith("+mj")) return this.major;
    if (name.startsWith("+mn")) return this.minor;
    return name;
  }
  /** Un nombre del esquema («accent1», «tx1», «bg2») según el mapa de la lámina o del documento. */
  scheme(name: string, map?: ColorMap): string {
    return this.colors[map?.[name] ?? ALIAS[name] ?? name] ?? "000000";
  }
  /** El color que describe un elemento (`a:srgbClr`, `a:schemeClr`…) o el primero que tenga adentro. `ph`: el de la forma. */
  color(e: El | null | undefined, map?: ColorMap, ph?: Color | null): Color | null {
    if (!e) return null;
    const c = COLOR.test(e.n) ? e : kids(e).find((k) => COLOR.test(k.n));
    if (!c) return null;
    let hex = "000000";
    let a = 1;
    if (c.n === "a:srgbClr") hex = (c.a.val ?? "").toUpperCase();
    else if (c.n === "a:sysClr") hex = (c.a.lastClr ?? (c.a.val === "window" ? "FFFFFF" : "000000")).toUpperCase();
    else if (c.n === "a:prstClr") hex = PRESET[c.a.val ?? ""] ?? "000000";
    else if (c.n === "a:hslClr") hex = fromHsl((numOf(c.a.hue) ?? 0) / 21_600_000, (numOf(c.a.sat) ?? 0) / 100_000, (numOf(c.a.lum) ?? 0) / 100_000);
    else if (c.n === "a:scrgbClr") hex = toHex(...(["r", "g", "b"].map((k) => 255 * ((numOf(c.a[k]) ?? 0) / 100_000) ** (1 / 2.2)) as Rgb));
    else if (c.a.val === "phClr") {
      if (!ph) return null;
      hex = ph.hex;
      a = ph.a;
    } else hex = this.scheme(c.a.val ?? "", map);
    if (!/^[0-9A-F]{6}$/.test(hex)) hex = "000000";
    for (const t of kids(c)) {
      const v = (numOf(t.a.val) ?? 0) / 100_000;
      const [h, s, l] = toHsl(hex);
      if (t.n === "a:alpha") a = v;
      else if (t.n === "a:lumMod") hex = fromHsl(h, s, clamp(l * v));
      else if (t.n === "a:lumOff") hex = fromHsl(h, s, clamp(l + v));
      else if (t.n === "a:lum") hex = fromHsl(h, s, clamp(v));
      else if (t.n === "a:satMod") hex = fromHsl(h, clamp(s * v), l);
      else if (t.n === "a:satOff") hex = fromHsl(h, clamp(s + v), l);
      else if (t.n === "a:hueMod") hex = fromHsl(h * v, s, l);
      else if (t.n === "a:hueOff") hex = fromHsl(h + (numOf(t.a.val) ?? 0) / 21_600_000, s, l);
      else if (t.n === "a:shade") hex = linear(hex, (x) => x * v);
      else if (t.n === "a:tint") hex = linear(hex, (x) => x * v + (1 - v));
      else if (t.n === "a:gray") hex = fromHsl(0, 0, l);
      else if (t.n === "a:inv") hex = toHex(...(rgb(hex).map((x) => 255 - x) as Rgb));
    }
    return { hex, a };
  }
}

/** Aclarar y oscurecer se calculan en luz lineal, como lo hace Office. */
function linear(hex: string, f: (x: number) => number): string {
  const up = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const down = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
  return toHex(...(rgb(hex).map((v) => 255 * down(clamp(f(up(v / 255))))) as Rgb));
}
