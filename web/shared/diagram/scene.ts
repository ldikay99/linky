/** Un diagrama ya acomodado, como la misma lista de figuras de las gráficas (chartScene.ts): la dibujan el PDF, la vista y la imagen. */
import type { Prim, Scene } from "../chartScene.js";
import { textWidth } from "../metrics.js";
import type { Connector, Laid, Shape, TextLine } from "./index.js";

const LEAD = 1.28;
const f = (n: number) => Math.round(n * 100) / 100;
const hex = (c?: string) => (c ? `#${c}` : undefined);

/** El contorno de una figura como trazo SVG. */
export function outline(s: Shape): string {
  const { x, y, w, h } = s;
  const p = (a: number, b: number) => `${f(x + a)} ${f(y + b)}`;
  const round = (r: number) => `M ${p(r, 0)} L ${p(w - r, 0)} Q ${p(w, 0)} ${p(w, r)} L ${p(w, h - r)} Q ${p(w, h)} ${p(w - r, h)} L ${p(r, h)} Q ${p(0, h)} ${p(0, h - r)} L ${p(0, r)} Q ${p(0, 0)} ${p(r, 0)} Z`;
  switch (s.kind) {
    case "round":
      return round(Math.min(6, w / 2, h / 2));
    case "person":
    case "cloud":
      return round(Math.min(h / 2, 16));
    case "band":
      return round(5);
    case "pill": {
      const r = Math.min(h / 2, w / 2, 22);
      const k = r * 0.448;
      return `M ${p(r, 0)} L ${p(w - r, 0)} C ${p(w - k, 0)} ${p(w, k)} ${p(w, r)} L ${p(w, h - r)} C ${p(w, h - k)} ${p(w - k, h)} ${p(w - r, h)} L ${p(r, h)} C ${p(k, h)} ${p(0, h - k)} ${p(0, h - r)} L ${p(0, r)} C ${p(0, k)} ${p(k, 0)} ${p(r, 0)} Z`;
    }
    case "diamond":
      return `M ${p(w / 2, 0)} L ${p(w, h / 2)} L ${p(w / 2, h)} L ${p(0, h / 2)} Z`;
    case "parallelogram":
      return `M ${p(12, 0)} L ${p(w, 0)} L ${p(w - 12, h)} L ${p(0, h)} Z`;
    case "document":
      return `M ${p(0, 0)} L ${p(w, 0)} L ${p(w, h - 7)} C ${p(w * 0.72, h - 18)} ${p(w * 0.3, h + 8)} ${p(0, h - 5)} Z`;
    case "cylinder":
      return `M ${p(0, 7)} C ${p(0, -2)} ${p(w, -2)} ${p(w, 7)} L ${p(w, h - 7)} C ${p(w, h + 2)} ${p(0, h + 2)} ${p(0, h - 7)} Z`;
    case "note":
      return `M ${p(0, 0)} L ${p(w - 11, 0)} L ${p(w, 11)} L ${p(w, h)} L ${p(0, h)} Z`;
    case "circle": {
      const r = w / 2;
      const k = r * 0.448;
      return `M ${p(r, 0)} C ${p(w - k, 0)} ${p(w, k)} ${p(w, r)} C ${p(w, h - k)} ${p(w - k, h)} ${p(r, h)} C ${p(k, h)} ${p(0, h - k)} ${p(0, r)} C ${p(0, k)} ${p(k, 0)} ${p(r, 0)} Z`;
    }
    default:
      return `M ${p(0, 0)} L ${p(w, 0)} L ${p(w, h)} L ${p(0, h)} Z`;
  }
}

/** Trazos que una figura lleva encima de su fondo (la tapa de un cilindro, el doblez de una nota, la cabeza de una persona). */
function extras(s: Shape): Prim[] {
  const { x, y, w } = s;
  const stroke = hex(s.stroke);
  const p = (a: number, b: number) => `${f(x + a)} ${f(y + b)}`;
  if (s.kind === "cylinder") return [{ k: "path", d: `M ${p(0, 7)} C ${p(0, 16)} ${p(w, 16)} ${p(w, 7)}`, stroke, w: 1.2 }];
  if (s.kind === "note") return [{ k: "path", d: `M ${p(w - 11, 0)} L ${p(w - 11, 11)} L ${p(w, 11)}`, stroke, w: 1.2 }];
  if (s.kind === "person")
    return [
      { k: "circle", cx: f(x + w / 2), cy: f(y + 9), r: 3.6, fill: stroke! },
      { k: "path", d: `M ${p(w / 2 - 7, 20)} C ${p(w / 2 - 7, 11.5)} ${p(w / 2 + 7, 11.5)} ${p(w / 2 + 7, 20)} Z`, fill: stroke },
    ];
  return [];
}

/** Dónde va cada renglón del texto de una figura (línea base). */
export function textLines(s: Shape): Array<TextLine & { x: number; y: number; anchor: "start" | "middle" | "end" }> {
  const lead = s.id.endsWith(":caja") ? 1.5 : LEAD;
  const total = s.lines.reduce((n, l) => n + l.size * lead, 0);
  const skip = s.kind === "person" ? 16 : s.kind === "cylinder" ? 10 : s.kind === "document" ? -8 : 0;
  let y = s.id.endsWith(":caja") ? s.y + 31 : s.top ? s.y + 7 : s.y + (s.h + skip - total) / 2;
  const x = s.align === "left" ? s.x + 10 : s.align === "right" ? s.x + s.w - 10 : s.x + s.w / 2;
  return s.lines.map((l) => {
    const at = { ...l, x, y: y + l.size * lead * 0.5 + l.size * 0.35, anchor: s.align === "left" ? ("start" as const) : s.align === "right" ? ("end" as const) : ("middle" as const) };
    y += l.size * lead;
    return at;
  });
}

/** El trazo de una conexión, con las esquinas apenas redondeadas. */
export function connectorPath(c: Connector): string {
  const pts = c.points;
  if (c.curve && pts.length === 4) return `M ${f(pts[0][0])} ${f(pts[0][1])} C ${f(pts[1][0])} ${f(pts[1][1])} ${f(pts[2][0])} ${f(pts[2][1])} ${f(pts[3][0])} ${f(pts[3][1])}`;
  let d = `M ${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 1; i < pts.length; i++) {
    const [x, y] = pts[i];
    if (i === pts.length - 1) {
      d += ` L ${f(x)} ${f(y)}`;
      break;
    }
    const [a, b] = [pts[i - 1], pts[i + 1]];
    const la = Math.hypot(x - a[0], y - a[1]);
    const lb = Math.hypot(b[0] - x, b[1] - y);
    const r = Math.min(5, la / 2, lb / 2);
    d += ` L ${f(x - ((x - a[0]) / (la || 1)) * r)} ${f(y - ((y - a[1]) / (la || 1)) * r)} Q ${f(x)} ${f(y)} ${f(x + ((b[0] - x) / (lb || 1)) * r)} ${f(y + ((b[1] - y) / (lb || 1)) * r)}`;
  }
  return d;
}

/** La punta de una flecha, orientada según el último tramo. */
export function arrowHead(c: Connector): Array<[number, number]> {
  const [a, b] = c.points.slice(-2);
  const n = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const [dx, dy] = [(b[0] - a[0]) / n, (b[1] - a[1]) / n];
  const s = Math.max(7, (c.width ?? 1.3) * 3.4);
  return [b, [b[0] - dx * s - dy * s * 0.48, b[1] - dy * s + dx * s * 0.48], [b[0] - dx * s + dy * s * 0.48, b[1] - dy * s - dx * s * 0.48]];
}

export function diagramScene(l: Laid, paper = "FFFFFF"): Scene {
  const items: Prim[] = [];
  const text = (s: Shape) => {
    for (const t of textLines(s)) if (t.t) items.push({ k: "text", x: f(t.x), y: f(t.y), text: t.t, size: t.size, anchor: t.anchor, fill: `#${t.ink}`, ...(t.bold ? { bold: true } : {}) });
  };
  const shape = (s: Shape) => {
    const stroke = s.kind === "plain" ? undefined : hex(s.stroke);
    items.push({ k: "path", d: outline(s), fill: hex(s.fill), stroke, w: 1.2, ...(s.dash ? { dash: [4, 3] } : {}) });
    items.push(...extras(s));
    if (s.kind !== "band") text(s);
  };
  l.shapes.filter((s) => s.kind === "band" || s.kind === "plain").forEach(shape);
  for (const c of l.connectors) {
    const pts = c.points;
    // La línea termina donde empieza la punta, para que no asome por delante.
    const cut = { ...c, points: [...pts] };
    if (c.end === "flecha" && !c.curve) {
      const [a, b] = pts.slice(-2);
      const n = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const s = Math.min(5, n * 0.8);
      cut.points[pts.length - 1] = [b[0] - ((b[0] - a[0]) / n) * s, b[1] - ((b[1] - a[1]) / n) * s];
    }
    items.push({ k: "path", d: connectorPath(cut), stroke: hex(c.color), w: c.width ?? 1.3, ...(c.dash ? { dash: [5, 4] } : {}) });
    if (c.end === "flecha") items.push({ k: "path", d: `M ${arrowHead(c).map(([x, y]) => `${f(x)} ${f(y)}`).join(" L ")} Z`, fill: hex(c.color) });
  }
  l.shapes.filter((s) => s.kind !== "band" && s.kind !== "plain").forEach(shape);
  // El título de un grupo va al frente, sobre su propio fondo: una flecha que entra no lo tacha.
  for (const b of l.shapes) {
    const [t] = b.kind === "band" ? textLines(b) : [];
    if (!t?.t) continue;
    items.push({ k: "rect", x: f(b.x + 6), y: f(b.y + 4), w: f(textWidth(t.t, t.size, true) + 8), h: 18, fill: hex(b.fill)! });
    text(b);
  }
  for (const t of l.labels) {
    if (!t.plain) items.push({ k: "rect", x: f(t.x - t.w / 2), y: f(t.y - t.h / 2), w: f(t.w), h: f(t.h), fill: `#${paper}`, opacity: 0.94 });
    const lead = t.size * LEAD;
    t.lines.forEach((x, i) => items.push({ k: "text", x: f(t.x), y: f(t.y - ((t.lines.length - 1) * lead) / 2 + i * lead + t.size * 0.35), text: x, size: t.size, anchor: "middle", fill: `#${t.ink}` }));
  }
  return { width: f(l.width), height: f(l.height), items };
}
