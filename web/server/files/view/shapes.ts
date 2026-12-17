/** Contornos de las formas de Office como trazos SVG, en el tamaño de la forma. Las que no están aquí salen como rectángulo. */
import { kids, kid, numOf, type El } from "./dom.ts";

type Pt = [number, number];
const f = (n: number) => Math.round(n * 100) / 100;
const poly = (pts: Pt[]) => `M${pts.map(([x, y]) => `${f(x)} ${f(y)}`).join("L")}Z`;
const box = (x: number, y: number, w: number, h: number) => poly([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
const ell = (cx: number, cy: number, rx: number, ry: number) => `M${f(cx - rx)} ${f(cy)}A${f(rx)} ${f(ry)} 0 1 1 ${f(cx + rx)} ${f(cy)}A${f(rx)} ${f(ry)} 0 1 1 ${f(cx - rx)} ${f(cy)}Z`;
const corner = (r: number, x: number, y: number) => (r ? `A${f(r)} ${f(r)} 0 0 1 ${f(x)} ${f(y)}` : "");
/** Rectángulo con un radio por esquina: arriba izquierda, arriba derecha, abajo derecha, abajo izquierda. */
const round = (w: number, h: number, [a, b, c, d]: number[]) => `M${f(a)} 0H${f(w - b)}${corner(b, w, b)}V${f(h - c)}${corner(c, w - c, h)}H${f(d)}${corner(d, 0, h - d)}V${f(a)}${corner(a, a, 0)}Z`;
const snip = (w: number, h: number, [a, b, c, d]: number[]) => poly([[a, 0], [w - b, 0], [w, b], [w, h - c], [w - c, h], [d, h], [0, h - d], [0, a]]);
function star(w: number, h: number, n: number, inner: number): string {
  const pts: Pt[] = [];
  for (let i = 0; i < n * 2; i++) {
    const r = i % 2 ? inner : 1;
    const a = -Math.PI / 2 + (Math.PI * i) / n;
    pts.push([w / 2 + (w / 2) * r * Math.cos(a), h / 2 + (h / 2) * r * Math.sin(a)]);
  }
  return poly(pts);
}
const ngon = (w: number, h: number, n: number) => star(w, h, n, Math.cos(Math.PI / n));

export type Outline = { d: string; /** Trazos encima, sin relleno. */ over?: string; evenOdd?: boolean };
type Shape = (w: number, h: number, A: (name: string, def: number) => number, s: number) => Outline | string;

/** `A(nombre, porDefecto)`: un ajuste de la forma como fracción; `s`: el lado corto. */
const SHAPES: Record<string, Shape> = {
  roundRect: (w, h, A, s) => {
    const r = s * Math.min(0.5, A("adj", 16_667));
    return round(w, h, [r, r, r, r]);
  },
  round1Rect: (w, h, A, s) => round(w, h, [0, s * A("adj", 16_667), 0, 0]),
  round2SameRect: (w, h, A, s) => {
    const [r, q] = [s * A("adj1", 16_667), s * A("adj2", 0)];
    return round(w, h, [r, r, q, q]);
  },
  round2DiagRect: (w, h, A, s) => {
    const [r, q] = [s * A("adj1", 16_667), s * A("adj2", 0)];
    return round(w, h, [r, q, r, q]);
  },
  snip1Rect: (w, h, A, s) => snip(w, h, [0, s * A("adj", 16_667), 0, 0]),
  snip2SameRect: (w, h, A, s) => {
    const [r, q] = [s * A("adj1", 16_667), s * A("adj2", 0)];
    return snip(w, h, [r, r, q, q]);
  },
  snip2DiagRect: (w, h, A, s) => {
    const [r, q] = [s * A("adj1", 0), s * A("adj2", 16_667)];
    return snip(w, h, [r, q, r, q]);
  },
  ellipse: (w, h) => ell(w / 2, h / 2, w / 2, h / 2),
  triangle: (w, h, A) => poly([[w * A("adj", 50_000), 0], [w, h], [0, h]]),
  flowChartMerge: (w, h) => poly([[0, 0], [w, 0], [w / 2, h]]),
  rtTriangle: (w, h) => poly([[0, 0], [w, h], [0, h]]),
  diamond: (w, h) => poly([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]),
  parallelogram: (w, h, A, s) => poly([[s * A("adj", 25_000), 0], [w, 0], [w - s * A("adj", 25_000), h], [0, h]]),
  flowChartInputOutput: (w, h) => poly([[w / 5, 0], [w, 0], [(w * 4) / 5, h], [0, h]]),
  trapezoid: (w, h, A, s) => poly([[s * A("adj", 25_000), 0], [w - s * A("adj", 25_000), 0], [w, h], [0, h]]),
  flowChartManualOperation: (w, h) => poly([[0, 0], [w, 0], [(w * 4) / 5, h], [w / 5, h]]),
  flowChartManualInput: (w, h) => poly([[0, h / 5], [w, 0], [w, h], [0, h]]),
  pentagon: (w, h) => ngon(w, h, 5),
  hexagon: (w, h, A, s) => {
    const x = s * A("adj", 25_000);
    return poly([[x, 0], [w - x, 0], [w, h / 2], [w - x, h], [x, h], [0, h / 2]]);
  },
  flowChartPreparation: (w, h) => poly([[w / 5, 0], [(w * 4) / 5, 0], [w, h / 2], [(w * 4) / 5, h], [w / 5, h], [0, h / 2]]),
  heptagon: (w, h) => ngon(w, h, 7),
  octagon: (w, h, A, s) => {
    const x = s * A("adj", 29_289);
    return snip(w, h, [x, x, x, x]);
  },
  decagon: (w, h) => ngon(w, h, 10),
  dodecagon: (w, h) => ngon(w, h, 12),
  plus: (w, h, A, s) => {
    const x = s * A("adj", 25_000);
    return poly([[x, 0], [w - x, 0], [w - x, x], [w, x], [w, h - x], [w - x, h - x], [w - x, h], [x, h], [x, h - x], [0, h - x], [0, x], [x, x]]);
  },
  mathMinus: (w, h) => box(w * 0.13, h * 0.38, w * 0.74, h * 0.24),
  star4: (w, h, A) => star(w, h, 4, A("adj", 12_500) * 2),
  star5: (w, h, A) => star(w, h, 5, A("adj", 19_098) * 2),
  star6: (w, h, A) => star(w, h, 6, A("adj", 28_868) * 2),
  rightArrow: (w, h, A, s) => {
    const [y, x] = [(h * (1 - A("adj1", 50_000))) / 2, w - s * A("adj2", 50_000)];
    return poly([[0, y], [x, y], [x, 0], [w, h / 2], [x, h], [x, h - y], [0, h - y]]);
  },
  notchedRightArrow: (w, h, A, s) => {
    const [y, x] = [(h * (1 - A("adj1", 50_000))) / 2, w - s * A("adj2", 50_000)];
    return poly([[0, y], [x, y], [x, 0], [w, h / 2], [x, h], [x, h - y], [0, h - y], [s * A("adj1", 50_000) * A("adj2", 50_000), h / 2]]);
  },
  leftArrow: (w, h, A, s) => {
    const [y, x] = [(h * (1 - A("adj1", 50_000))) / 2, s * A("adj2", 50_000)];
    return poly([[0, h / 2], [x, 0], [x, y], [w, y], [w, h - y], [x, h - y], [x, h]]);
  },
  upArrow: (w, h, A, s) => {
    const [x, y] = [(w * (1 - A("adj1", 50_000))) / 2, s * A("adj2", 50_000)];
    return poly([[w / 2, 0], [w, y], [w - x, y], [w - x, h], [x, h], [x, y], [0, y]]);
  },
  downArrow: (w, h, A, s) => {
    const [x, y] = [(w * (1 - A("adj1", 50_000))) / 2, h - s * A("adj2", 50_000)];
    return poly([[x, 0], [w - x, 0], [w - x, y], [w, y], [w / 2, h], [0, y], [x, y]]);
  },
  leftRightArrow: (w, h, A, s) => {
    const [y, x] = [(h * (1 - A("adj1", 50_000))) / 2, s * A("adj2", 50_000)];
    return poly([[0, h / 2], [x, 0], [x, y], [w - x, y], [w - x, 0], [w, h / 2], [w - x, h], [w - x, h - y], [x, h - y], [x, h]]);
  },
  upDownArrow: (w, h, A, s) => {
    const [x, y] = [(w * (1 - A("adj1", 50_000))) / 2, s * A("adj2", 50_000)];
    return poly([[w / 2, 0], [w, y], [w - x, y], [w - x, h - y], [w, h - y], [w / 2, h], [0, h - y], [x, h - y], [x, y], [0, y]]);
  },
  homePlate: (w, h, A, s) => {
    const x = w - s * A("adj", 50_000);
    return poly([[0, 0], [x, 0], [w, h / 2], [x, h], [0, h]]);
  },
  chevron: (w, h, A, s) => {
    const x = s * A("adj", 50_000);
    return poly([[0, 0], [w - x, 0], [w, h / 2], [w - x, h], [0, h], [x, h / 2]]);
  },
  donut: (w, h, A, s) => {
    const t = s * A("adj", 25_000);
    return { d: ell(w / 2, h / 2, w / 2, h / 2) + ell(w / 2, h / 2, Math.max(0.1, w / 2 - t), Math.max(0.1, h / 2 - t)), evenOdd: true };
  },
  frame: (w, h, A, s) => {
    const t = s * A("adj1", 12_500);
    return { d: box(0, 0, w, h) + box(t, t, w - 2 * t, h - 2 * t), evenOdd: true };
  },
  halfFrame: (w, h, A, s) => {
    const [t, u] = [s * A("adj1", 33_333), s * A("adj2", 33_333)];
    return poly([[0, 0], [w, 0], [w - (t * w) / h, t], [u, t], [u, h - (u * h) / w], [0, h]]);
  },
  corner: (w, h, A, s) => {
    const [t, u] = [s * A("adj1", 50_000), s * A("adj2", 50_000)];
    return poly([[0, 0], [u, 0], [u, h - t], [w, h - t], [w, h], [0, h]]);
  },
  heart: (w, h) => `M${f(w / 2)} ${f(h / 4)}C${f(w * 0.7)} ${f(-h * 0.2)} ${f(w * 1.2)} ${f(h * 0.25)} ${f(w / 2)} ${f(h)}C${f(-w * 0.2)} ${f(h * 0.25)} ${f(w * 0.3)} ${f(-h * 0.2)} ${f(w / 2)} ${f(h / 4)}Z`,
  cloud: (w, h) => {
    const p = (...v: number[]) => v.map((n, i) => f(n * (i % 2 ? h : w))).join(" ");
    return `M${p(0.1, 0.4)}C${p(0, 0.2, 0.2, 0.05, 0.33, 0.13)}C${p(0.42, 0, 0.58, 0, 0.63, 0.1)}C${p(0.78, 0, 0.92, 0.12, 0.88, 0.3)}C${p(1.03, 0.42, 1, 0.65, 0.86, 0.7)}C${p(0.84, 0.9, 0.68, 0.94, 0.58, 0.86)}C${p(0.48, 1.02, 0.3, 1, 0.25, 0.86)}C${p(0.08, 0.9, 0.02, 0.7, 0.07, 0.62)}C${p(-0.02, 0.55, 0, 0.43, 0.1, 0.4)}Z`;
  },
  can: (w, h, A, s) => drum(w, h, (s * A("adj", 25_000)) / 2),
  flowChartMagneticDisk: (w, h) => drum(w, h, h / 6),
  cube: (w, h, A, s) => {
    const t = s * A("adj", 25_000);
    return { d: poly([[0, t], [t, 0], [w, 0], [w, h - t], [w - t, h], [0, h]]), over: `M0 ${f(t)}H${f(w - t)}V${f(h)}M${f(w - t)} ${f(t)}L${f(w)} 0` };
  },
  bevel: (w, h, A, s) => {
    const t = s * A("adj", 12_500);
    return { d: box(0, 0, w, h), over: `${box(t, t, w - 2 * t, h - 2 * t)}M0 0L${f(t)} ${f(t)}M${f(w)} 0L${f(w - t)} ${f(t)}M${f(w)} ${f(h)}L${f(w - t)} ${f(h - t)}M0 ${f(h)}L${f(t)} ${f(h - t)}` };
  },
  foldedCorner: (w, h, A, s) => {
    const t = s * A("adj", 16_667);
    return { d: poly([[0, 0], [w, 0], [w, h - t], [w - t, h], [0, h]]), over: `M${f(w - t)} ${f(h)}L${f(w - t * 0.8)} ${f(h - t * 0.8)}L${f(w)} ${f(h - t)}` };
  },
  flowChartTerminator: (w, h, _A, s) => round(w, h, [s / 2, s / 2, s / 2, s / 2]),
  flowChartDocument: (w, h) => `M0 0H${f(w)}V${f(h * 0.8)}C${f(w / 2)} ${f(h * 0.8)} ${f(w / 2)} ${f(h * 1.1)} 0 ${f(h * 0.93)}Z`,
  flowChartPredefinedProcess: (w, h) => ({ d: box(0, 0, w, h), over: `M${f(w / 8)} 0V${f(h)}M${f((w * 7) / 8)} 0V${f(h)}` }),
  flowChartInternalStorage: (w, h) => ({ d: box(0, 0, w, h), over: `M${f(w / 8)} 0V${f(h)}M0 ${f(h / 8)}H${f(w)}` }),
  flowChartOffpageConnector: (w, h) => poly([[0, 0], [w, 0], [w, h * 0.8], [w / 2, h], [0, h * 0.8]]),
  flowChartDelay: (w, h) => `M0 0H${f(w / 2)}A${f(w / 2)} ${f(h / 2)} 0 0 1 ${f(w / 2)} ${f(h)}H0Z`,
  flowChartPunchedCard: (w, h) => poly([[w / 5, 0], [w, 0], [w, h], [0, h], [0, h / 5]]),
  lightningBolt: (w, h) => poly(([[0.39, 0], [0.6, 0.28], [0.51, 0.32], [0.77, 0.56], [0.68, 0.6], [1, 1], [0.46, 0.69], [0.56, 0.63], [0.24, 0.45], [0.36, 0.38], [0, 0.18]] as Pt[]).map(([x, y]) => [x * w, y * h])),
  teardrop: (w, h) => `M0 ${f(h / 2)}A${f(w / 2)} ${f(h / 2)} 0 0 1 ${f(w / 2)} 0H${f(w)}V${f(h / 2)}A${f(w / 2)} ${f(h / 2)} 0 0 1 0 ${f(h / 2)}Z`,
  line: (w, h) => `M0 0L${f(w)} ${f(h)}`,
  bentConnector2: (w, h) => `M0 0H${f(w)}V${f(h)}`,
  bentConnector3: (w, h, A) => `M0 0H${f(w * A("adj1", 50_000))}V${f(h)}H${f(w)}`,
  bentConnector4: (w, h, A) => `M0 0H${f(w * A("adj1", 50_000))}V${f(h * A("adj2", 50_000))}H${f(w)}V${f(h)}`,
  bentConnector5: (w, h, A) => `M0 0H${f(w * A("adj1", 50_000))}V${f(h * A("adj2", 50_000))}H${f(w * A("adj3", 50_000))}V${f(h)}H${f(w)}`,
  curvedConnector2: (w, h) => `M0 0C${f(w / 2)} 0 ${f(w)} ${f(h / 2)} ${f(w)} ${f(h)}`,
  curvedConnector3: (w, h, A) => `M0 0C${f(w * A("adj1", 50_000))} 0 ${f(w * A("adj1", 50_000))} ${f(h)} ${f(w)} ${f(h)}`,
  leftBracket: (w, h, A, s) => {
    const r = Math.min(h / 2, s * A("adj", 8_333));
    return `M${f(w)} 0A${f(w)} ${f(r)} 0 0 0 0 ${f(r)}V${f(h - r)}A${f(w)} ${f(r)} 0 0 0 ${f(w)} ${f(h)}`;
  },
  rightBracket: (w, h, A, s) => {
    const r = Math.min(h / 2, s * A("adj", 8_333));
    return `M0 0A${f(w)} ${f(r)} 0 0 1 ${f(w)} ${f(r)}V${f(h - r)}A${f(w)} ${f(r)} 0 0 1 0 ${f(h)}`;
  },
  leftBrace: (w, h, A, s) => {
    const [r, y, m] = [Math.min(h / 4, s * A("adj1", 8_333)), h * A("adj2", 50_000), w / 2];
    const a = (sweep: number, x: number, v: number) => `A${f(m)} ${f(r)} 0 0 ${sweep} ${f(x)} ${f(v)}`;
    return `M${f(w)} 0${a(0, m, r)}V${f(y - r)}${a(1, 0, y)}${a(1, m, y + r)}V${f(h - r)}${a(0, w, h)}`;
  },
  rightBrace: (w, h, A, s) => {
    const [r, y, m] = [Math.min(h / 4, s * A("adj1", 8_333)), h * A("adj2", 50_000), w / 2];
    const a = (sweep: number, x: number, v: number) => `A${f(m)} ${f(r)} 0 0 ${sweep} ${f(x)} ${f(v)}`;
    return `M0 0${a(1, m, r)}V${f(y - r)}${a(0, w, y)}${a(0, m, y + r)}V${f(h - r)}${a(1, 0, h)}`;
  },
  bracketPair: (w, h, A, s) => {
    const r = s * A("adj", 16_667);
    return `M${f(r)} 0A${f(r)} ${f(r)} 0 0 0 0 ${f(r)}V${f(h - r)}A${f(r)} ${f(r)} 0 0 0 ${f(r)} ${f(h)}M${f(w - r)} 0A${f(r)} ${f(r)} 0 0 1 ${f(w)} ${f(r)}V${f(h - r)}A${f(r)} ${f(r)} 0 0 1 ${f(w - r)} ${f(h)}`;
  },
  wedgeRectCallout: (w, h, A) => balloon(w, h, A, 0),
  wedgeRoundRectCallout: (w, h, A, s) => balloon(w, h, A, s * A("adj3", 16_667)),
  wedgeEllipseCallout: (w, h, A) => {
    const [tx, ty] = [w / 2 + w * A("adj1", -20_833), h / 2 + h * A("adj2", 62_500)];
    const a = Math.atan2((ty - h / 2) / h, (tx - w / 2) / w);
    const p = (q: number) => `${f(w / 2 + (w / 2) * Math.cos(q))} ${f(h / 2 + (h / 2) * Math.sin(q))}`;
    return `M${f(tx)} ${f(ty)}L${p(a + 0.2)}A${f(w / 2)} ${f(h / 2)} 0 1 1 ${p(a - 0.2)}Z`;
  },
};
/** Las que se dibujan igual que otra. */
const SAME: Record<string, string> = { flowChartAlternateProcess: "roundRect", flowChartConnector: "ellipse", flowChartExtract: "triangle", flowChartDecision: "diamond", mathPlus: "plus", straightConnector1: "line", curvedConnector4: "curvedConnector3", curvedConnector5: "curvedConnector3", cloudCallout: "cloud", noSmoking: "donut" };
/** No encierran un área: solo se dibuja la línea. */
const OPEN = /^(line|straightConnector1|(bent|curved)Connector\d|arc|(left|right)(Bracket|Brace)|bracketPair)$/;
export const isOpen = (name: string) => OPEN.test(name);

function drum(w: number, h: number, r: number): Outline {
  return { d: `M0 ${f(r)}A${f(w / 2)} ${f(r)} 0 0 1 ${f(w)} ${f(r)}V${f(h - r)}A${f(w / 2)} ${f(r)} 0 0 1 0 ${f(h - r)}Z`, over: `M0 ${f(r)}A${f(w / 2)} ${f(r)} 0 0 0 ${f(w)} ${f(r)}` };
}

/** Globo rectangular con la punta hacia donde apuntan sus ajustes. */
function balloon(w: number, h: number, A: (k: string, d: number) => number, r: number): string {
  const [tx, ty] = [w / 2 + w * A("adj1", -20_833), h / 2 + h * A("adj2", 62_500)];
  const [dx, dy] = [(tx - w / 2) / w, (ty - h / 2) / h];
  const upright = Math.abs(dy) >= Math.abs(dx);
  const [bx, by] = [dx > 0 ? w * 0.58 : w * 0.17, dy > 0 ? h * 0.58 : h * 0.17];
  const tip = (on: boolean, x1: number, y1: number, x2: number, y2: number) => (on ? `L${f(x1)} ${f(y1)}L${f(tx)} ${f(ty)}L${f(x2)} ${f(y2)}` : "");
  return (
    `M${f(r)} 0${tip(upright && dy < 0, bx, 0, bx + w * 0.25, 0)}L${f(w - r)} 0${corner(r, w, r)}${tip(!upright && dx > 0, w, by, w, by + h * 0.25)}L${f(w)} ${f(h - r)}${corner(r, w - r, h)}` +
    `${tip(upright && dy >= 0, bx + w * 0.25, h, bx, h)}L${f(r)} ${f(h)}${corner(r, 0, h - r)}${tip(!upright && dx <= 0, 0, by + h * 0.25, 0, by)}L0 ${f(r)}${corner(r, r, 0)}Z`
  );
}

/** Arcos, tortas y anillos: de un ángulo a otro en el sentido del reloj. */
function sector(name: string, w: number, h: number, adj: Record<string, number>): string {
  const deg = (k: string, def: number) => (((adj[k] ?? def) / 60_000) * Math.PI) / 180;
  const [a0, a1] = name === "arc" ? [deg("adj1", 16_200_000), deg("adj2", 0)] : name === "pie" ? [deg("adj1", 0), deg("adj2", 16_200_000)] : name === "chord" ? [deg("adj1", 2_700_000), deg("adj2", 16_200_000)] : [deg("adj1", 10_800_000), deg("adj2", 0)];
  const sweep = (((a1 - a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
  const big = sweep > Math.PI ? 1 : 0;
  const p = (a: number, k = 1) => `${f(w / 2 + (w / 2) * k * Math.cos(a))} ${f(h / 2 + (h / 2) * k * Math.sin(a))}`;
  const arc = `M${p(a0)}A${f(w / 2)} ${f(h / 2)} 0 ${big} 1 ${p(a1)}`;
  if (name === "arc") return arc;
  if (name === "chord") return `${arc}Z`;
  if (name === "pie") return `${arc}L${f(w / 2)} ${f(h / 2)}Z`;
  const k = Math.max(0.02, 1 - (2 * (adj.adj3 ?? 25_000)) / 100_000);
  return `${arc}L${p(a1, k)}A${f((w / 2) * k)} ${f((h / 2) * k)} 0 ${big} 0 ${p(a0, k)}Z`;
}

export function preset(name: string, w: number, h: number, adj: Record<string, number>): Outline {
  if (/^(pie|chord|arc|blockArc)$/.test(name)) return { d: sector(name, w, h, adj) };
  const many = /^star(7|8|10|12|16|24|32)$/.exec(name);
  if (many) return { d: star(w, h, Number(many[1]), ((adj.adj ?? 37_500) / 100_000) * 2) };
  const r = SHAPES[SAME[name] ?? name]?.(w, h, (k, def) => (adj[k] ?? def) / 100_000, Math.min(w, h)) ?? box(0, 0, w, h);
  return typeof r === "string" ? { d: r } : r;
}

/** Forma dibujada a mano: sus trazos, con las guías que usa (en unidades de Office). */
export function custom(geom: El, w: number, h: number): Outline | null {
  const [W, H] = [w * 9525, h * 9525];
  const g: Record<string, number> = { w: W, h: H, l: 0, t: 0, r: W, b: H, wd2: W / 2, hd2: H / 2, hc: W / 2, vc: H / 2, ss: Math.min(W, H), ls: Math.max(W, H), cd2: 10_800_000, cd4: 5_400_000, cd8: 2_700_000, "3cd4": 16_200_000 };
  const val = (t: string | undefined): number => (t === undefined ? 0 : (g[t] ?? numOf(t) ?? 0));
  const rad = (v: number) => ((v / 60_000) * Math.PI) / 180;
  const ops: Record<string, (x: number, y: number, z: number) => number> = {
    val: (x) => x,
    "*/": (x, y, z) => (x * y) / (z || 1),
    "+-": (x, y, z) => x + y - z,
    "+/": (x, y, z) => (x + y) / (z || 1),
    "?:": (x, y, z) => (x > 0 ? y : z),
    abs: (x) => Math.abs(x),
    max: (x, y) => Math.max(x, y),
    min: (x, y) => Math.min(x, y),
    pin: (x, y, z) => Math.min(z, Math.max(x, y)),
    sqrt: (x) => Math.sqrt(x),
    mod: (x, y, z) => Math.hypot(x, y, z),
    sin: (x, y) => x * Math.sin(rad(y)),
    cos: (x, y) => x * Math.cos(rad(y)),
    tan: (x, y) => x * Math.tan(rad(y)),
    at2: (x, y) => (Math.atan2(y, x) * 180 * 60_000) / Math.PI,
    cat2: (x, y, z) => x * Math.cos(Math.atan2(z, y)),
    sat2: (x, y, z) => x * Math.sin(Math.atan2(z, y)),
  };
  for (const gd of [...kids(kid(geom, "a:avLst")), ...kids(kid(geom, "a:gdLst"))]) {
    const [op, ...args] = (gd.a.fmla ?? "").split(/\s+/);
    const r = ops[op]?.(val(args[0]), val(args[1]), val(args[2])) ?? 0;
    g[gd.a.name ?? ""] = Number.isFinite(r) ? r : 0;
  }
  let d = "";
  let over = "";
  for (const p of kids(kid(geom, "a:pathLst"))) {
    const [sx, sy] = [w / (numOf(p.a.w) || W), h / (numOf(p.a.h) || H)];
    let s = "";
    let at: Pt = [0, 0];
    const show = ([x, y]: Pt) => `${f(x)} ${f(y)}`;
    for (const c of kids(p)) {
      const pts = kids(c).filter((k) => k.n === "a:pt").map((e): Pt => [val(e.a.x) * sx, val(e.a.y) * sy]);
      const last = pts[pts.length - 1];
      if (c.n === "a:close") s += "Z";
      else if (c.n === "a:arcTo") {
        const [rx, ry] = [val(c.a.wR) * sx, val(c.a.hR) * sy];
        const [a0, sw] = [rad(val(c.a.stAng)), rad(val(c.a.swAng))];
        const [cx, cy] = [at[0] - rx * Math.cos(a0), at[1] - ry * Math.sin(a0)];
        const whole = Math.abs(sw) > 6.28;
        // Una vuelta completa va en dos arcos: uno solo no se puede trazar.
        for (const q of whole ? [sw / 2, sw] : [sw]) {
          at = [cx + rx * Math.cos(a0 + q), cy + ry * Math.sin(a0 + q)];
          s += `A${f(rx)} ${f(ry)} 0 ${!whole && Math.abs(sw) > Math.PI ? 1 : 0} ${sw > 0 ? 1 : 0} ${show(at)}`;
        }
      } else if (last) {
        const letter = c.n === "a:moveTo" ? "M" : c.n === "a:lnTo" ? "L" : c.n === "a:cubicBezTo" && pts.length === 3 ? "C" : c.n === "a:quadBezTo" && pts.length === 2 ? "Q" : "";
        if (letter) {
          s += letter + pts.map(show).join(" ");
          at = last;
        }
      }
    }
    if (p.a.fill === "none") over += s;
    else d += s;
  }
  return d || over ? { d, ...(over ? { over } : {}) } : null;
}
