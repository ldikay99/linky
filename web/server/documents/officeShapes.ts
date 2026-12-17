/**
 * Un diagrama como un grupo de formas de Office (DrawingML): en PowerPoint, Word y Excel la persona puede mover un nodo, cambiar su
 * texto o su color con las herramientas de siempre. Y las imágenes, con su recorte. El mismo contenido para los tres programas;
 * cambia solo el envoltorio de cada uno.
 */
import type { Connector, Laid, Shape } from "../../shared/diagram/index.js";
import type { Lang, Theme } from "../../shared/documents.js";
import { NS, esc } from "./ooxml.js";

/** p: PowerPoint · wps: Word · xdr: Excel. */
type Host = "p" | "wps" | "xdr";
type Out = { host: Host; next: () => number; theme: Theme; lang: Lang };

const PT = 12_700;
const e = (n: number) => Math.round(n * PT);
const solid = (c: string) => `<a:solidFill><a:srgbClr val="${c}"/></a:solidFill>`;
const locale = (l: Lang) => (l === "es" ? "es-CO" : "en-US");

/** La forma de Office que corresponde, con su ajuste cuando lo lleva. */
function preset(s: Shape): string {
  const g = (name: string, av = "") => `<a:prstGeom prst="${name}"><a:avLst>${av}</a:avLst></a:prstGeom>`;
  const radius = (r: number) => g("roundRect", `<a:gd name="adj" fmla="val ${Math.round((Math.min(r, s.w / 2, s.h / 2) / Math.min(s.w, s.h)) * 100_000)}"/>`);
  switch (s.kind) {
    case "round":
    case "band":
      return radius(6);
    case "person":
    case "cloud":
      return radius(16);
    case "pill":
      return radius(22);
    case "diamond":
      return g("flowChartDecision");
    case "parallelogram":
      return g("parallelogram", `<a:gd name="adj" fmla="val ${Math.round((12 / Math.min(s.w, s.h)) * 100_000)}"/>`);
    case "document":
      return g("flowChartDocument");
    case "cylinder":
      return g("can", `<a:gd name="adj" fmla="val ${Math.round((14 / Math.min(s.w, s.h)) * 100_000)}"/>`);
    case "note":
      return g("foldedCorner");
    case "circle":
      return g("ellipse");
    default:
      return g("rect");
  }
}

type Line = { t: string; size: number; ink: string; bold?: boolean };
function body(lines: Line[], align: string, anchor: string, inset: [number, number, number, number], o: Out, loose = false): string {
  const [l, t, r, b] = inset.map(e);
  const props = `wrap="square" lIns="${l}" tIns="${t}" rIns="${r}" bIns="${b}" anchor="${anchor}"`;
  if (o.host === "wps") {
    const jc = { l: "left", ctr: "center", r: "right" }[align];
    const p = lines
      .map((x) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${loose ? 290 : 240}" w:lineRule="auto"/><w:jc w:val="${jc}"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="${o.theme.font}" w:hAnsi="${o.theme.font}" w:cs="${o.theme.font}"/>${x.bold ? "<w:b/>" : ""}<w:color w:val="${x.ink}"/><w:sz w:val="${Math.max(2, Math.round(x.size * 2))}"/></w:rPr><w:t xml:space="preserve">${esc(x.t)}</w:t></w:r></w:p>`)
      .join("");
    return `${lines.length ? `<wps:txbx><w:txbxContent>${p}</w:txbxContent></wps:txbx>` : ""}<wps:bodyPr ${props}><a:noAutofit/></wps:bodyPr>`;
  }
  const p = lines.map((x) => `<a:p><a:pPr algn="${align}">${loose ? '<a:lnSpc><a:spcPct val="122000"/></a:lnSpc>' : ""}</a:pPr><a:r><a:rPr lang="${locale(o.lang)}" sz="${Math.max(100, Math.round(x.size * 100))}" b="${x.bold ? 1 : 0}">${solid(x.ink)}<a:latin typeface="${o.theme.font}"/><a:cs typeface="${o.theme.font}"/></a:rPr><a:t>${esc(x.t)}</a:t></a:r></a:p>`).join("");
  return `<${o.host}:txBody><a:bodyPr ${props}><a:noAutofit/></a:bodyPr><a:lstStyle/>${p || `<a:p><a:endParaRPr lang="${locale(o.lang)}"/></a:p>`}</${o.host}:txBody>`;
}

function sp(name: string, pr: string, text: string, o: Out, box = false): string {
  const id = o.next();
  const t = box ? ' txBox="1"' : "";
  if (o.host === "wps") return `<wps:wsp><wps:cNvPr id="${id}" name="${esc(name)}"/><wps:cNvSpPr${t}/><wps:spPr>${pr}</wps:spPr>${text}</wps:wsp>`;
  const nv = o.host === "p" ? "<p:nvPr/>" : "";
  return `<${o.host}:sp${o.host === "xdr" ? ' macro="" textlink=""' : ""}><${o.host}:nvSpPr><${o.host}:cNvPr id="${id}" name="${esc(name)}"/><${o.host}:cNvSpPr${t}/>${nv}</${o.host}:nvSpPr><${o.host}:spPr>${pr}</${o.host}:spPr>${text}</${o.host}:sp>`;
}

const xfrm = (x: number, y: number, w: number, h: number) => `<a:xfrm><a:off x="${e(x)}" y="${e(y)}"/><a:ext cx="${Math.max(1, e(w))}" cy="${Math.max(1, e(h))}"/></a:xfrm>`;

function shape(s: Shape, o: Out, k: number): string {
  const ln = s.kind === "plain" || !s.stroke ? "<a:ln><a:noFill/></a:ln>" : `<a:ln w="${e(1.2 * k)}">${solid(s.stroke)}${s.dash ? '<a:prstDash val="dash"/>' : ""}</a:ln>`;
  const name = s.lines.map((l) => l.t).join(" ") || "Forma";
  // Los campos de una entidad empiezan debajo de su encabezado, que es otra forma encima.
  const fields = s.id.endsWith(":caja");
  const pad: [number, number, number, number] = fields ? [10 * k, 30 * k, 2, 0] : s.align === "left" ? [10 * k, (s.top ? 5 : 2) * k, 2, 0] : s.kind === "diamond" ? [0, 0, 0, 0] : [3 * k, (s.kind === "person" ? 17 : s.kind === "cylinder" ? 0 : 1) * k, 3 * k, (s.kind === "document" ? 8 : 1) * k];
  const texts = body(s.lines, s.align === "left" ? "l" : s.align === "right" ? "r" : "ctr", s.top ? "t" : "ctr", pad, o, fields);
  const main = sp(name, `${xfrm(s.x, s.y, s.w, s.h)}${preset(s)}${s.fill ? solid(s.fill) : "<a:noFill/>"}${ln}`, texts, o);
  if (s.kind !== "person") return main;
  // La cabeza y los hombros de la persona, como dos formas chicas encima.
  const [cx, c] = [s.x + s.w / 2, s.stroke!];
  const blank = body([], "ctr", "ctr", [0, 0, 0, 0], o);
  const g = (n: string) => `<a:prstGeom prst="${n}"><a:avLst/></a:prstGeom>${solid(c)}<a:ln><a:noFill/></a:ln>`;
  return main + sp("Cabeza", xfrm(cx - 3.6 * k, s.y + 5.4 * k, 7.2 * k, 7.2 * k) + g("ellipse"), blank, o) + sp("Hombros", xfrm(cx - 7 * k, s.y + 13.6 * k, 14 * k, 6.6 * k) + g("round2SameRect").replace("<a:avLst/>", '<a:avLst><a:gd name="adj1" fmla="val 50000"/><a:gd name="adj2" fmla="val 0"/></a:avLst>'), blank, o);
}

/** Una conexión como trazo libre con su punta: conserva el camino que no cruza ningún nodo. */
function connector(c: Connector, o: Out, k: number): string {
  const xs = c.points.map((p) => p[0]);
  const ys = c.points.map((p) => p[1]);
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
  const [w, h] = [Math.max(...xs) - x0, Math.max(...ys) - y0];
  const pt = ([x, y]: [number, number]) => `<a:pt x="${e(x - x0)}" y="${e(y - y0)}"/>`;
  const path =
    c.curve && c.points.length === 4
      ? `<a:moveTo>${pt(c.points[0])}</a:moveTo><a:cubicBezTo>${c.points.slice(1).map(pt).join("")}</a:cubicBezTo>`
      : c.points.map((p, i) => (i ? `<a:lnTo>${pt(p)}</a:lnTo>` : `<a:moveTo>${pt(p)}</a:moveTo>`)).join("");
  const geom = `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="${Math.max(1, e(w))}" h="${Math.max(1, e(h))}" fill="none">${path}</a:path></a:pathLst></a:custGeom>`;
  const ln = `<a:ln w="${e((c.width ?? 1.3) * k)}">${solid(c.color)}${c.dash ? '<a:prstDash val="dash"/>' : ""}<a:round/>${c.end === "flecha" ? '<a:tailEnd type="triangle" w="med" len="med"/>' : ""}</a:ln>`;
  return sp("Conexión", `${xfrm(x0, y0, w, h)}${geom}<a:noFill/>${ln}`, body([], "ctr", "ctr", [0, 0, 0, 0], o), o);
}

/** Las formas del diagrama escaladas a `box` (puntos), con su esquina en `at`. El texto se escala con ellas. */
export function diagramShapes(l: Laid, box: { w: number; h: number }, at: { x: number; y: number }, o: Out): string {
  const k = Math.min(box.w / l.width, box.h / l.height);
  const X = (n: number) => at.x + n * k;
  const Y = (n: number) => at.y + n * k;
  const grow = (s: Shape): Shape => ({ ...s, x: X(s.x), y: Y(s.y), w: s.w * k, h: s.h * k, lines: s.lines.map((t) => ({ ...t, size: t.size * k })) });
  const out: string[] = [];
  const back = (s: Shape) => s.kind === "band" || s.kind === "plain";
  for (const s of l.shapes.filter(back)) out.push(shape(grow(s), o, k));
  for (const c of l.connectors) out.push(connector({ ...c, points: c.points.map(([x, y]) => [X(x), Y(y)]) }, o, k));
  for (const s of l.shapes.filter((x) => !back(x))) out.push(shape(grow(s), o, k));
  for (const t of l.labels) {
    const [w, h] = [(t.w + 8) * k, t.h * k];
    out.push(sp(t.lines.join(" "), `${xfrm(X(t.x) - w / 2, Y(t.y) - h / 2, w, h)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${t.plain ? "<a:noFill/>" : solid(o.theme.paper)}<a:ln><a:noFill/></a:ln>`, body(t.lines.map((x) => ({ t: x, size: t.size * k, ink: t.ink })), "ctr", "ctr", [0, 0, 0, 0], o), o, true));
  }
  return out.join("");
}

/** El grupo completo. En Word va dentro de un dibujo en línea; en PowerPoint y Excel, en su lugar de la lámina u hoja. */
export function diagramGroup(l: Laid, box: { w: number; h: number }, at: { x: number; y: number }, name: string, alt: string, o: Out): string {
  const frame = `<a:xfrm><a:off x="${e(at.x)}" y="${e(at.y)}"/><a:ext cx="${e(box.w)}" cy="${e(box.h)}"/><a:chOff x="${e(at.x)}" y="${e(at.y)}"/><a:chExt cx="${e(box.w)}" cy="${e(box.h)}"/></a:xfrm>`;
  if (o.host === "wps") return `<wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr>${frame}</wpg:grpSpPr>${diagramShapes(l, box, at, o)}</wpg:wgp>`;
  const h = o.host;
  return `<${h}:grpSp><${h}:nvGrpSpPr><${h}:cNvPr id="${o.next()}" name="${esc(name)}" descr="${esc(alt)}"/><${h}:cNvGrpSpPr/>${h === "p" ? "<p:nvPr/>" : ""}</${h}:nvGrpSpPr><${h}:grpSpPr>${frame}</${h}:grpSpPr>${diagramShapes(l, box, at, o)}</${h}:grpSp>`;
}

/** Recorte centrado de una imagen para que llene una caja de otra proporción, en milésimas de por ciento por lado. */
export function cropOf(image: { width: number; height: number }, ratio: number): { l: number; t: number } {
  const own = image.width / image.height;
  return own > ratio ? { l: Math.round(((1 - ratio / own) / 2) * 100_000), t: 0 } : { l: 0, t: Math.round(((1 - own / ratio) / 2) * 100_000) };
}

/** El relleno y la forma de una imagen (recortada, o en círculo). */
export function pictureFill(ns: "pic" | "p" | "xdr", rid: string, image: { width: number; height: number }, box: { x: number; y: number; w: number; h: number }, round: boolean): string {
  const c = cropOf(image, box.w / box.h);
  const crop = c.l > 60 || c.t > 60 ? `<a:srcRect l="${c.l}" t="${c.t}" r="${c.l}" b="${c.t}"/>` : "";
  return `<${ns}:blipFill><a:blip xmlns:r="${NS.r}" r:embed="${rid}"/>${crop}<a:stretch><a:fillRect/></a:stretch></${ns}:blipFill><${ns}:spPr>${xfrm(box.x, box.y, box.w, box.h)}<a:prstGeom prst="${round ? "ellipse" : "rect"}"><a:avLst/></a:prstGeom></${ns}:spPr>`;
}
