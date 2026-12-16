/**
 * Un valor de Excel escrito como lo muestra Excel en español de Colombia: miles con punto, decimales con coma, fechas con los
 * nombres en español (o en inglés si el formato lo pide), secciones por signo y colores.
 */

export const BUILTIN: Record<number, string> = {
  0: "General", 1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 5: '"$"#,##0;-"$"#,##0', 6: '"$"#,##0;[Red]-"$"#,##0', 7: '"$"#,##0.00;-"$"#,##0.00', 8: '"$"#,##0.00;[Red]-"$"#,##0.00', 9: "0%", 10: "0.00%", 11: "0.00E+00", 12: "# ?/?", 13: "# ??/??",
  14: "d/mm/yyyy", 15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy", 18: "h:mm AM/PM", 19: "h:mm:ss AM/PM", 20: "h:mm", 21: "h:mm:ss", 22: "d/mm/yyyy h:mm", 37: "#,##0;-#,##0", 38: "#,##0;[Red]-#,##0", 39: "#,##0.00;-#,##0.00", 40: "#,##0.00;[Red]-#,##0.00",
  41: '_-* #,##0_-;-* #,##0_-;_-* "-"_-;_-@_-', 42: '_-"$"* #,##0_-;-"$"* #,##0_-;_-"$"* "-"_-;_-@_-', 43: '_-* #,##0.00_-;-* #,##0.00_-;_-* "-"??_-;_-@_-', 44: '_-"$"* #,##0.00_-;-"$"* #,##0.00_-;_-"$"* "-"??_-;_-@_-', 45: "mm:ss", 46: "[h]:mm:ss", 47: "mm:ss.0", 48: "##0.0E+0", 49: "@",
};
const COLORS: Record<string, string> = { black: "#000000", white: "#FFFFFF", red: "#FF0000", green: "#00FF00", blue: "#0000FF", yellow: "#FFFF00", magenta: "#FF00FF", cyan: "#00FFFF" };
const MONTHS = { es: ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"], en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] };
const DAYS = { es: ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"], en: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] };

type Tok = { k: "lit" | "num" | "date" | "text" | "gen" | "fill"; v: string };
type Section = { toks: Tok[]; color?: string; test?: (n: number) => boolean; date: boolean; lang: "es" | "en"; pct: number; num?: NumSpec };
type NumSpec = { int: string; dec: string; exp: string; thousands: boolean; scale: number; frac?: number };
const cache = new Map<string, Section[]>();

function parse(code: string): Section[] {
  const hit = cache.get(code);
  if (hit) return hit;
  const parts: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === "\\" && !q) cur += c + (code[++i] ?? "");
    else {
      if (c === '"') q = !q;
      if (c === ";" && !q) {
        parts.push(cur);
        cur = "";
      } else cur += c;
    }
  }
  parts.push(cur);
  const out = parts.slice(0, 4).map(section);
  if (cache.size > 500) cache.clear();
  cache.set(code, out);
  return out;
}

function section(src: string): Section {
  const s: Section = { toks: [], date: false, lang: "es", pct: 0 };
  const lit = (v: string) => {
    const last = s.toks[s.toks.length - 1];
    if (last?.k === "lit") last.v += v;
    else s.toks.push({ k: "lit", v });
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '"') {
      const e = src.indexOf('"', i + 1);
      lit(src.slice(i + 1, e < 0 ? undefined : e));
      i = e < 0 ? src.length : e + 1;
    } else if (c === "\\") {
      lit(src[i + 1] ?? "");
      i += 2;
    } else if (c === "_") {
      lit(" ".slice(0, /[-() ]/.test(src[i + 1] ?? "") ? 1 : 0));
      i += 2;
    } else if (c === "*") {
      s.toks.push({ k: "fill", v: src[i + 1] ?? " " });
      i += 2;
    } else if (c === "[") {
      const e = src.indexOf("]", i);
      const t = src.slice(i + 1, e < 0 ? undefined : e);
      const cond = /^(<=|>=|<>|<|>|=)(-?[\d.]+)$/.exec(t);
      if (COLORS[t.toLowerCase()]) s.color = COLORS[t.toLowerCase()];
      else if (cond) {
        const n = Number(cond[2]);
        s.test = { "<": (v: number) => v < n, ">": (v: number) => v > n, "<=": (v: number) => v <= n, ">=": (v: number) => v >= n, "=": (v: number) => v === n, "<>": (v: number) => v !== n }[cond[1]];
      } else if (t.startsWith("$")) {
        const [sym, loc] = t.slice(1).split("-");
        if (sym) lit(sym);
        if (/^(0*409|en)/i.test(loc ?? "")) s.lang = "en";
      } else if (/^(h+|m+|s+)$/i.test(t)) {
        s.toks.push({ k: "date", v: `[${t.toLowerCase()}]` });
        s.date = true;
      }
      i = e < 0 ? src.length : e + 1;
    } else if (/^general/i.test(src.slice(i))) {
      s.toks.push({ k: "gen", v: "" });
      i += 7;
    } else if (/^(am\/pm|a\/p)/i.test(src.slice(i))) {
      const m = /^(am\/pm|a\/p)/i.exec(src.slice(i))![0];
      s.toks.push({ k: "date", v: "ap" });
      i += m.length;
    } else if (/[ymdhs]/i.test(c)) {
      const m = /^(y+|m+|d+|h+|s+)/i.exec(src.slice(i))![0].toLowerCase();
      s.toks.push({ k: "date", v: m });
      s.date = true;
      i += m.length;
    } else if (/[0#?]/.test(c) || (c === "." && /[0#?]/.test(src[i + 1] ?? ""))) {
      const m = /^[0#?.,]+(?:E[+-]?[0#?]+)?/i.exec(src.slice(i))![0];
      if (s.date) {
        // Fracciones de segundo: «ss.000».
        s.toks.push({ k: "date", v: `.${m.replace(/[^0]/g, "")}` });
        i += m.length;
        continue;
      }
      const frac = /^\s*\/\s*([?#0]+|\d+)/.exec(src.slice(i + m.length)) ?? /^\s+[?#0]+\s*\/\s*([?#0]+|\d+)/.exec(src.slice(i + m.length));
      const [mant, exp = ""] = m.split(/E/i);
      const [int, dec = ""] = mant.split(".");
      const tail = /,+$/.exec(dec ? dec : int)?.[0].length ?? 0;
      const ints = int.replace(/,+$/, dec ? "$&" : "");
      if (!s.num) {
        s.num = { int: ints.replaceAll(",", ""), dec: dec.replaceAll(",", ""), exp, thousands: ints.includes(","), scale: 1000 ** tail, ...(frac ? { frac: frac[1].length } : {}) };
        s.toks.push({ k: "num", v: "" });
      } else lit(m.replace(/[#?]/g, ""));
      i += m.length + (frac ? frac[0].length : 0);
    } else if (c === "@") {
      s.toks.push({ k: "text", v: "" });
      i++;
    } else {
      if (c === "%") s.pct++;
      if (s.date && c === "." && /^\.0+/.test(src.slice(i))) {
        const m = /^\.0+/.exec(src.slice(i))![0];
        s.toks.push({ k: "date", v: m });
        i += m.length;
        continue;
      }
      lit(c);
      i++;
    }
  }
  // «m» es minuto si va junto a la hora o los segundos; si no, es mes.
  const dates = s.toks.filter((t) => t.k === "date");
  dates.forEach((t, k) => {
    if ((t.v === "m" || t.v === "mm") && (/^\[?h/.test(dates[k - 1]?.v ?? "") || /^s/.test(dates[k + 1]?.v ?? ""))) t.v = t.v === "m" ? "n" : "nn";
  });
  return s;
}

/** ¿El formato escribe una fecha o una hora? */
export const isDateFormat = (code: string) => parse(code)[0].date;

const group = (s: string) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ".");

/** El formato «General»: hasta once cifras, sin ceros de más. */
export function general(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const a = Math.abs(n);
  if (a !== 0 && (a >= 1e11 || a < 1e-9)) {
    const [m, e] = n.toExponential(5).split("e");
    return `${String(Number(m)).replace(".", ",")}E${e[0]}${e.slice(1).padStart(2, "0")}`;
  }
  return String(Number(n.toPrecision(a >= 1 ? 11 : 10))).includes("e") ? n.toFixed(9).replace(/0+$/, "").replace(".", ",") : String(Number(n.toPrecision(a >= 1 ? 11 : 10))).replace(".", ",");
}

/** Redondeo como el de Excel: 1,005 con dos decimales es 1,01, no 1. */
const fixed = (n: number, d: number) => {
  const r = Number(`${Math.round(Number(`${n.toPrecision(15)}e${d}`))}e-${d}`);
  return (Number.isFinite(r) ? r : n).toFixed(d);
};

function number(n: number, f: NumSpec): string {
  const v = n / f.scale;
  if (f.frac) {
    const max = 10 ** Math.min(3, f.frac) - 1;
    const whole = Math.trunc(v);
    const x = v - whole;
    let best: [number, number] = [0, 1];
    for (let d = 1; d <= max; d++) {
      const k = Math.round(x * d);
      if (Math.abs(x - k / d) < Math.abs(x - best[0] / best[1]) - 1e-12) best = [k, d];
    }
    return best[0] === 0 ? String(whole) : `${whole ? `${whole} ` : ""}${best[0]}/${best[1]}`;
  }
  if (f.exp) {
    const [m, e] = v.toExponential(Math.min(20, f.dec.length)).split("e");
    return `${m.replace(".", ",")}E${e[0]}${e.slice(1).padStart(f.exp.replace(/[+-]/, "").length, "0")}`;
  }
  const [i, d = ""] = fixed(v, Math.min(20, f.dec.length)).split(".");
  const min = f.int.replace(/[^0]/g, "").length;
  let int = i === "0" && !min ? "" : i.padStart(min, "0");
  if (f.thousands) int = group(int);
  let dec = d;
  // Los decimales opcionales (#) no se escriben si son cero.
  while (dec && f.dec[dec.length - 1] !== "0" && dec.endsWith("0")) dec = dec.slice(0, -1);
  return dec || f.dec.includes("0") ? `${int},${dec}` : int;
}

/** Día de una fecha de Excel, con su 29 de febrero de 1900 que no existió. */
export function dateParts(serial: number, d1904 = false) {
  const s = d1904 ? serial + 1462 : serial;
  const day = Math.floor(s + 1e-9);
  const ms = Math.round((s - day) * 86_400_000);
  const d = new Date((day - (day > 59 ? 25_569 : 25_568)) * 86_400_000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), w: day === 60 ? 3 : d.getUTCDay(), ms, serial: s };
}

function date(serial: number, s: Section, d1904: boolean): string {
  const round = s.toks.some((t) => /^\.0/.test(t.v)) ? serial : Math.round(serial * 86_400) / 86_400;
  const p = dateParts(round, d1904);
  const sec = Math.floor(p.ms / 1000 + 1e-6);
  const [h, mi, se] = [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60];
  const ap = s.toks.some((t) => t.v === "ap");
  const two = (n: number) => String(n).padStart(2, "0");
  const total = p.serial * 86_400;
  return s.toks
    .map((t) => {
      if (t.k !== "date") return t.k === "lit" ? t.v : "";
      const h12 = ap ? h % 12 || 12 : h;
      const month = MONTHS[s.lang][p.m];
      const dayName = DAYS[s.lang][p.w];
      switch (t.v) {
        case "yy": case "y": return two(p.y % 100);
        case "yyyy": case "yyy": return String(p.y);
        case "m": return String(p.m + 1);
        case "mm": return two(p.m + 1);
        case "mmm": return s.lang === "es" ? month.slice(0, 3) : month.slice(0, 3);
        case "mmmm": return month;
        case "mmmmm": return month[0].toUpperCase();
        case "d": return String(p.d);
        case "dd": return two(p.d);
        case "ddd": return dayName.slice(0, 3);
        case "dddd": return dayName;
        case "h": return String(h12);
        case "hh": return two(h12);
        case "n": return String(mi);
        case "nn": return two(mi);
        case "s": return String(se);
        case "ss": return two(se);
        case "ap": return s.lang === "es" ? (h < 12 ? "a. m." : "p. m.") : h < 12 ? "AM" : "PM";
        case "[h]": case "[hh]": return String(Math.floor(total / 3600 + 1e-6)).padStart(t.v.length - 2, "0");
        case "[m]": case "[mm]": return String(Math.floor(total / 60 + 1e-6)).padStart(t.v.length - 2, "0");
        case "[s]": case "[ss]": return String(Math.floor(total + 1e-6)).padStart(t.v.length - 2, "0");
        default: return t.v[0] === "." ? `,${String(Math.round((p.ms % 1000) / 10 ** (3 - Math.min(3, t.v.length - 1)))).padStart(t.v.length - 1, "0")}` : "";
      }
    })
    .join("");
}

/** El valor como se ve en la celda, con el color que pide el formato. */
export function formatCell(v: number | string | boolean, code: string, d1904 = false): { text: string; color?: string } {
  if (typeof v === "boolean") return { text: v ? "VERDADERO" : "FALSO" };
  const secs = parse(code);
  if (typeof v === "string") {
    const s = secs.length === 4 ? secs[3] : secs.find((x) => x.toks.some((t) => t.k === "text"));
    return s ? { text: s.toks.map((t) => (t.k === "text" ? v : t.k === "lit" ? t.v : "")).join(""), ...(s.color ? { color: s.color } : {}) } : { text: v };
  }
  let s = secs[0];
  let n = v;
  if (secs.some((x) => x.test)) s = secs.find((x) => x.test?.(v)) ?? secs.find((x, i) => !x.test && i > 0) ?? secs[0];
  else if (secs.length > 1 && v < 0) {
    s = secs[1];
    n = -v;
  } else if (secs.length > 2 && v === 0) s = secs[2];
  const color = s.color ? { color: s.color } : {};
  if (s.date) return { text: v < 0 ? "########" : date(n, s, d1904), ...color };
  if (!s.toks.length) return { text: secs.length > 1 ? "" : general(n), ...color };
  const shown = n * 100 ** s.pct;
  // Un negativo sin sección propia lleva su signo, salvo que al redondear quede en cero.
  const body = s.toks.map((t) => (t.k === "num" ? number(Math.abs(shown), s.num!) : t.k === "gen" ? general(Math.abs(shown)) : t.k === "lit" ? t.v : t.k === "text" ? general(shown) : t.k === "fill" ? "\u0001" : "")).join("");
  const minus = n < 0 && /[1-9]/.test(body) ? "-" : "";
  return { text: `${minus}${body}`, ...color };
}
