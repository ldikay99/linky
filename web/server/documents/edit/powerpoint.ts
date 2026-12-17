/**
 * Cambios en un PowerPoint que subió la persona, y láminas nuevas con su plantilla: los títulos y textos van en los marcadores de sus
 * diseños, así toman su letra, sus colores y su fondo. Corre en el hilo aislado (ver worker.ts).
 */
import { chartParts, describeChart, setChart } from "./charts.ts";
import { cellRef, quote, runSegments, short, spliceText, xmlText, type Change, type Fragment, type Look } from "./common.ts";
import { chartSpec, takeImage, type Content } from "./content.ts";
import { EditError, resolvePart, type Package } from "./package.ts";
import type { Node, XmlEditor } from "./xmlEdit.ts";

const PRES = "ppt/presentation.xml";
const PML = "application/vnd.openxmlformats-officedocument.presentationml";
const EMU_PT = 12_700;
type Bad = (why: string) => never;
type Slide = { ref: string; part: string; rid: string };
export type Frame = { x: number; y: number; w: number; h: number };

const slidesOf = (pkg: Package): Slide[] => {
  const rels = new Map(pkg.rels(PRES).map((r) => [r.id, r.part]));
  return pkg.commit(PRES).root.all("p:sldId").flatMap((n) => (rels.get(n.attr("r:id") ?? "") ? [{ part: rels.get(n.attr("r:id")!)!, rid: n.attr("r:id")! }] : [])).map((s, i) => ({ ref: `d${i + 1}`, ...s }));
};

type Shape = { ref: string; kind: "titulo" | "texto" | "tabla" | "grafica" | "imagen" | "grupo"; node: Node };
const SHAPES = new Set(["p:sp", "p:graphicFrame", "p:pic", "p:grpSp"]);
/** Las piezas de una lámina, en el orden en que están: c1… los cuadros de texto, t1… tablas, g1… gráficas, i1… imágenes, f1… grupos. */
function shapes(e: XmlEditor): Shape[] {
  const n = { c: 0, t: 0, g: 0, i: 0, f: 0 };
  return (e.find("p:spTree")?.children ?? []).filter((x) => SHAPES.has(x.name)).flatMap((node): Shape[] => {
    const ph = node.all("p:ph")[0];
    if (node.name === "p:sp") {
      if (/^(title|ctrTitle)$/.test(ph?.attr("type") ?? "")) return [{ ref: "titulo", kind: "titulo", node }];
      return node.child("p:txBody") && !/^(sldNum|dt|ftr)$/.test(ph?.attr("type") ?? "") ? [{ ref: `c${++n.c}`, kind: "texto", node }] : [];
    }
    if (node.name === "p:pic") return [{ ref: `i${++n.i}`, kind: "imagen", node }];
    if (node.name === "p:grpSp") return [{ ref: `f${++n.f}`, kind: "grupo", node }];
    if (node.all("a:tbl").length) return [{ ref: `t${++n.t}`, kind: "tabla", node }];
    return node.all("c:chart").length ? [{ ref: `g${++n.g}`, kind: "grafica", node }] : [{ ref: `f${++n.f}`, kind: "grupo", node }];
  });
}
const paras = (e: XmlEditor, n: Node) => n.all("a:p").map((p) => p.all("a:t").map((t) => e.text(t)).join(""));
const textOf = (e: XmlEditor, n: Node) => paras(e, n.child("p:txBody") ?? n).join("\n");
const frameOf = (n: Node): Frame | null => {
  const x = n.child("p:spPr")?.child("a:xfrm") ?? n.child("p:xfrm") ?? n.child("p:grpSpPr")?.child("a:xfrm");
  const [o, s] = [x?.child("a:off"), x?.child("a:ext")];
  return o && s ? { x: Number(o.attr("x")) / EMU_PT, y: Number(o.attr("y")) / EMU_PT, w: Number(s.attr("cx")) / EMU_PT, h: Number(s.attr("cy")) / EMU_PT } : null;
};

// ---- diseños de la plantilla
type Layout = { part: string; type: string; name: string; title: Node | null; body: Node[]; frame: Frame };
function layouts(pkg: Package): Layout[] {
  const out: Layout[] = [];
  const size = slideSize(pkg);
  for (const m of pkg.rels(PRES).filter((r) => r.type === "slideMaster")) {
    const me = pkg.commit(m.part);
    const own = (me.find("p:spTree")?.kids("p:sp") ?? []).filter((s) => s.all("p:ph").length);
    const masterBody = own.find((s) => s.all("p:ph")[0].attr("type") === "body");
    const masterFrame = (masterBody && frameOf(masterBody)) ?? { x: size.w * 0.05, y: size.h * 0.25, w: size.w * 0.9, h: size.h * 0.65 };
    for (const l of pkg.rels(m.part).filter((r) => r.type === "slideLayout")) {
      const e = pkg.commit(l.part);
      const root = e.find("p:sldLayout");
      const sps = (e.find("p:spTree")?.kids("p:sp") ?? []).filter((s) => s.all("p:ph").length);
      const type = (s: Node) => s.all("p:ph")[0].attr("type") ?? "obj";
      const body = sps.filter((s) => ["obj", "body", "subTitle", "tbl", "chart", "dgm", "media", "pic"].includes(type(s)));
      const frames = body.map(frameOf).filter((f): f is Frame => f !== null);
      const frame = frames.length ? frames.reduce((a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.max(a.x + a.w, b.x + b.w) - Math.min(a.x, b.x), h: Math.max(a.y + a.h, b.y + b.h) - Math.min(a.y, b.y) })) : masterFrame;
      out.push({ part: l.part, type: root?.attr("type") ?? "", name: e.find("p:cSld")?.attr("name") ?? "", title: sps.find((s) => /^(title|ctrTitle)$/.test(type(s))) ?? null, body, frame });
    }
  }
  return out;
}
/** El diseño que pide una lámina: primero por su clase, luego por su nombre, y si no hay, uno con título. */
function pickLayout(list: Layout[], kind: string): Layout {
  const want: Record<string, [string[], RegExp]> = {
    portada: [["title"], /portada|title slide|diapositiva de t[ií]tulo|cover/i],
    seccion: [["secHead"], /secci[oó]n|section/i],
    cierre: [["secHead", "title"], /cierre|gracias|closing|end/i],
    texto: [["obj", "tx"], /t[ií]tulo y (objetos|contenido|texto)|title and content/i],
    titulo: [["titleOnly"], /solo el t[ií]tulo|s[oó]lo t[ií]tulo|title only/i],
  };
  const [types, name] = want[kind] ?? want.titulo;
  const withTitle = list.filter((l) => l.title);
  return types.map((t) => withTitle.find((l) => l.type === t)).find(Boolean) ?? withTitle.find((l) => name.test(l.name)) ?? (kind === "titulo" ? withTitle.find((l) => l.type === "obj") : undefined) ?? (kind !== "texto" && kind !== "titulo" ? withTitle.find((l) => l.type === "title") : withTitle.find((l) => l.body.length)) ?? withTitle[0] ?? list[0];
}
export function slideSize(pkg: Package) {
  const s = pkg.commit(PRES).find("p:sldSz");
  return { w: Number(s?.attr("cx") ?? 12_192_000) / EMU_PT, h: Number(s?.attr("cy") ?? 6_858_000) / EMU_PT };
}

export function editPowerPoint(pkg: Package, changes: Change[], fragments: Array<Fragment | null>): string[] {
  const done: string[] = [];
  const first = slidesOf(pkg);
  changes.forEach((c, at) => {
    const bad: Bad = (why) => {
      throw new EditError(`cambio ${at + 1} (${c.accion}): ${why}`);
    };
    const v = c.valores ?? {};
    const find = (raw: string | undefined): { slide: Slide | null; shape?: Shape } => {
      const now = slidesOf(pkg);
      const text = (raw ?? "").trim();
      if (!text || text.toLowerCase() === "doc") return { slide: null };
      const m = /^(d\d+)(?:\.(titulo|[ctgif]\d+|tabla|grafica|imagen))?$/i.exec(text);
      const part = m ? first.find((s) => s.ref === m[1].toLowerCase())?.part : undefined;
      const slide = m ? (now.find((s) => s.part === part) ?? now.find((s) => s.ref === m[1].toLowerCase())) : now.filter((s) => titleOf(pkg, s).toLowerCase() === text.toLowerCase())[0];
      if (!slide) return bad(`no existe «${raw}». Esta presentación tiene ${now.map((s) => `${s.ref}${titleOf(pkg, s) ? ` «${short(titleOf(pkg, s), 30)}»` : ""}`).join(", ")}`);
      if (!m?.[2]) return { slide };
      const key = { tabla: "t1", grafica: "g1", imagen: "i1" }[m[2].toLowerCase()] ?? m[2].toLowerCase();
      const all = shapes(pkg.commit(slide.part));
      const shape = all.find((s) => s.ref === key) ?? bad(`${slide.ref} no tiene «${m[2]}»: tiene ${all.map((s) => s.ref).join(", ") || "nada que cambiar"}`);
      return { slide, shape };
    };
    const t = find(c.accion === "agregar" && !c.en ? c.a : c.en);
    const name = (s: Slide) => `Lámina ${slidesOf(pkg).findIndex((x) => x.part === s.part) + 1}${titleOf(pkg, s) ? ` «${short(titleOf(pkg, s), 36)}»` : ""}`;

    if (c.accion === "reemplazar") {
      if (!c.buscar) bad("falta «buscar»");
      const parts = t.slide ? [t.slide.part, ...notesOf(pkg, t.slide.part)] : slidesOf(pkg).flatMap((s) => [s.part, ...notesOf(pkg, s.part)]);
      let n = 0;
      for (const exact of [true, false]) {
        if (n) break;
        for (const part of parts) {
          const e = pkg.commit(part);
          const scope = t.shape && part === t.slide!.part ? shapes(e).find((s) => s.ref === t.shape!.ref)!.node : e.root;
          for (const p of scope.all("a:p")) n += spliceText(e, runSegments(e, p.all("a:t")), c.buscar!, c.reemplazo ?? "", exact, (x) => `<a:t>${xmlText(x)}</a:t>`);
          pkg.commit(part);
        }
      }
      if (!n) bad(`no aparece «${short(c.buscar!, 60)}»`);
      done.push(`«${short(c.buscar!, 40)}» → «${short(c.reemplazo ?? "", 40)}» (${n} ${n === 1 ? "vez" : "veces"})`);
      return;
    }
    if (c.accion === "mover") {
      const to = find(c.a).slide ?? bad("falta «a»: junto a qué lámina va");
      if (!t.slide || t.shape) bad("se mueven láminas completas: {\"en\": \"d5\", \"a\": \"d2\", \"antes\": true}");
      if (to.part === t.slide!.part) bad("ya está ahí");
      const said = name(t.slide!);
      place(pkg, t.slide!.rid, to.rid, c.antes ?? false);
      done.push(`${said}: se movió, ahora es la ${slidesOf(pkg).findIndex((s) => s.part === t.slide!.part) + 1}`);
      return;
    }
    if (c.accion === "quitar") {
      if (!t.slide) return bad("di qué se quita: una lámina (d3) o una pieza (d3.i1)");
      const e = pkg.commit(t.slide.part);
      if (t.shape?.kind === "tabla" && (Array.isArray(v.filas) || Array.isArray(v.columnas))) {
        done.push(`${name(t.slide)}: ${dropCells(e, t.shape.node, v, bad)}`);
        pkg.commit(t.slide.part);
        return;
      }
      if (t.shape) {
        done.push(`${name(t.slide)}: se quitó ${WHAT[t.shape.kind]}`);
        e.remove(t.shape.node);
        pkg.commit(t.slide.part);
        return;
      }
      if (slidesOf(pkg).length < 2) bad("es la única lámina");
      done.push(`${name(t.slide)}: se quitó`);
      dropSlide(pkg, t.slide);
      return;
    }
    if (c.accion === "agregar") {
      const f = fragments[at];
      if (f?.slide) {
        const s = addSlide(pkg, f, t.slide, c.antes ?? false);
        done.push(`Lámina «${short(f.slide.titulo, 40)}»: se agregó, es la ${slidesOf(pkg).findIndex((x) => x.part === s) + 1}`);
        return;
      }
      if (typeof v.copiar === "string") {
        const from = find(v.copiar).slide ?? bad("«copiar» es una lámina, por ejemplo d3");
        const s = copySlide(pkg, from, t.slide ?? from, c.antes ?? false);
        done.push(`Copia de ${name(from)}: se agregó, es la ${slidesOf(pkg).findIndex((x) => x.part === s) + 1}`);
        return;
      }
      if (!t.slide) return bad("di en qué lámina va («en»: «d3»)");
      const e = pkg.commit(t.slide.part);
      if (!f && t.shape?.kind === "tabla" && (Array.isArray(v.filas) || v.columna)) {
        done.push(`${name(t.slide)}: ${addCells(e, t.shape.node, v, bad)}`);
        pkg.commit(t.slide.part);
        return;
      }
      if (!f) return bad("di qué se agrega: una lámina {\"titulo\", \"puntos\"…}, {\"copiar\": \"d3\"}, filas de una tabla, o {\"tipo\": \"grafica\" | \"tabla\" | \"diagrama\" | \"imagen\"}");
      paste(pkg, t.slide.part, f);
      done.push(`${name(t.slide)}: ${f.said}`);
      return;
    }
    if (!t.slide) return bad("di en qué lámina («en»: «d3» o «d3.c1»)");
    const e = pkg.commit(t.slide.part);
    if (c.accion === "celdas") {
      if (t.shape?.kind !== "tabla") return bad("las celdas son de una tabla: «d3.t1»");
      const rows = t.shape.node.all("a:tr").map((r) => r.kids("a:tc"));
      for (const [raw, value] of Object.entries((v.celdas as Record<string, unknown>) ?? v)) {
        const ref = cellRef(raw) ?? bad(`«${raw}» no es una celda, por ejemplo B2`);
        const cell = rows[ref.row - 1]?.[ref.col - 1] ?? bad(`${raw} no existe: la tabla tiene ${rows.length} filas y ${rows[0]?.length ?? 0} columnas`);
        done.push(`${name(t.slide)}, ${raw.toUpperCase()}: de ${short(paras(e, cell).join(" ") || "nada", 40)} a ${short(String(value ?? "nada"), 40)}`);
        setText(e, cell.child("a:txBody")!, String(value ?? ""));
      }
      pkg.commit(t.slide.part);
      return;
    }
    if (c.accion !== "poner") return bad("esa acción no sirve en un PowerPoint");
    if (t.shape?.kind === "grafica") {
      const rid = t.shape.node.all("c:chart")[0].attr("r:id");
      const part = pkg.rels(t.slide.part).find((r) => r.id === rid)?.part ?? bad("no se encontró esa gráfica");
      done.push(...setChart(pkg, part, v, fragments[at], `${name(t.slide)}, gráfica`, bad));
      if (!("x" in v || "y" in v || "ancho" in v || "alto" in v)) return;
    }
    const said: string[] = [];
    if (!t.shape && typeof v.notas === "string") {
      setNotes(pkg, t.slide.part, v.notas);
      said.push("notas del orador");
    }
    const shape = t.shape ?? shapes(pkg.commit(t.slide.part)).find((s) => s.kind === "titulo");
    const ed = pkg.commit(t.slide.part);
    const node = shapes(ed).find((s) => s.ref === (shape?.ref ?? ""))?.node;
    const text = t.shape ? v.texto : v.titulo;
    if (typeof text === "string") {
      if (!node?.child("p:txBody")) return bad(t.shape ? "esa pieza no lleva texto" : "esa lámina no tiene título");
      const old = textOf(ed, node);
      setText(ed, node.child("p:txBody")!, text);
      said.push(`${t.shape && t.shape.kind !== "titulo" ? "texto" : "título"}, de ${quote(short(old, 40))} a ${quote(short(text, 40))}`);
    }
    const f = fragments[at];
    if (t.shape?.kind === "imagen" && f?.image && node) {
      const part = pkg.fresh("ppt/media/image", f.image.type);
      pkg.write(part, f.image.bytes);
      pkg.addType(f.image.type, `image/${f.image.type}`);
      const id = pkg.addRel(t.slide.part, "image", `../media/${part.split("/").pop()}`);
      const blip = node.all("a:blip")[0];
      ed.setAttrs(blip, { "r:embed": id });
      for (const x of blip.children) ed.remove(x);
      const crop = node.all("a:srcRect")[0];
      // Ocupa el mismo lugar: se recorta por los lados en vez de deformarse.
      const box = frameOf(node);
      if (box) {
        const [have, want] = [f.image.width / f.image.height, box.w / box.h];
        const cut = have > want ? { l: (1 - want / have) / 2, t: 0 } : { l: 0, t: (1 - have / want) / 2 };
        const rect = `<a:srcRect l="${Math.round(cut.l * 1e5)}" t="${Math.round(cut.t * 1e5)}" r="${Math.round(cut.l * 1e5)}" b="${Math.round(cut.t * 1e5)}"/>`;
        if (crop) ed.replace(crop, rect);
        else ed.after(blip, rect);
      }
      said.push(`se cambió la imagen por «${f.image.name}»`);
    }
    if (node && ["x", "y", "ancho", "alto"].some((k) => typeof v[k] === "number")) {
      const x = node.child("p:spPr")?.child("a:xfrm") ?? node.child("p:xfrm") ?? node.child("p:grpSpPr")?.child("a:xfrm");
      const own = frameOf(node);
      if (!x || !own) return bad("esa pieza toma su lugar del diseño: muévela desde PowerPoint");
      const cm = (k: string, d: number) => Math.round((typeof v[k] === "number" ? (v[k] as number) * 28.3465 : d) * EMU_PT);
      const w = cm("ancho", own.w);
      const h = typeof v.alto === "number" ? cm("alto", own.h) : shape?.kind === "imagen" && typeof v.ancho === "number" ? Math.round((w * own.h) / own.w) : cm("alto", own.h);
      ed.setAttrs(x.child("a:off")!, { x: String(cm("x", own.x)), y: String(cm("y", own.y)) });
      ed.setAttrs(x.child("a:ext")!, { cx: String(w), cy: String(h) });
      said.push("lugar y tamaño");
    }
    pkg.commit(t.slide.part);
    const look = ["negrita", "cursiva", "subrayado", "color", "tamano", "letra", "alinear"].filter((k) => k in v);
    if (look.length && t.shape) {
      const again = pkg.commit(t.slide.part);
      const box = shapes(again).find((s) => s.ref === t.shape!.ref)!.node;
      restyle(again, box, v, bad);
      pkg.commit(t.slide.part);
      said.push(look.map((k) => (k === "tamano" ? `tamaño ${v[k]}` : v[k] === true ? k : v[k] === false ? `sin ${k}` : `${k} ${v[`${k}Dicho`] ?? v[k]}`)).join(", "));
    }
    if (said.length) done.push(`${name(t.slide)}: ${said.join("; ")}`);
    else if (t.shape?.kind !== "grafica") bad("en una lámina se cambia titulo y notas; en un cuadro (d3.c1), texto, negrita, color, tamano…; en cualquiera, x, y, ancho y alto en cm");
  });
  return done;
}
const WHAT: Record<Shape["kind"], string> = { titulo: "el título", texto: "un cuadro de texto", tabla: "la tabla", grafica: "la gráfica", imagen: "una imagen", grupo: "un dibujo" };

const titleOf = (pkg: Package, s: Slide) => {
  const e = pkg.commit(s.part);
  const t = shapes(e).find((x) => x.kind === "titulo");
  return t ? textOf(e, t.node).replace(/\s+/g, " ").trim() : "";
};

// ---- texto
/** Un renglón por párrafo; cada uno conserva el formato del que reemplaza, y los de más copian el último. */
function setText(e: XmlEditor, body: Node, text: string) {
  const old = body.kids("a:p");
  const lines = text.split("\n");
  const make = (p: Node | undefined, t: string) => {
    const pPr = p?.child("a:pPr");
    const r = p?.kids("a:r")[0]?.child("a:rPr") ?? p?.child("a:endParaRPr");
    const rPr = r ? e.outer(r).replace(/^<a:endParaRPr/, "<a:rPr").replace(/<\/a:endParaRPr>$/, "</a:rPr>") : "";
    return `<a:p>${pPr ? e.outer(pPr) : ""}${t ? `<a:r>${rPr || '<a:rPr lang="es-CO"/>'}<a:t>${xmlText(t)}</a:t></a:r>` : ""}</a:p>`;
  };
  const xml = lines.map((t, i) => make(old[Math.min(i, old.length - 1)], t)).join("");
  if (old.length) {
    e.replace(old[0], xml);
    for (const p of old.slice(1)) e.remove(p);
  } else e.append(body, xml);
}

const RPR = ["a:ln", "a:noFill", "a:solidFill", "a:gradFill", "a:blipFill", "a:pattFill", "a:grpFill", "a:effectLst", "a:effectDag", "a:highlight", "a:uLnTx", "a:uLn", "a:uFillTx", "a:uFill", "a:latin", "a:ea", "a:cs", "a:sym", "a:hlinkClick", "a:hlinkMouseOver", "a:rtl", "a:extLst"];
function restyle(e: XmlEditor, box: Node, look: Look, bad: Bad) {
  const attrs: Record<string, string> = {};
  if ("negrita" in look) attrs.b = look.negrita ? "1" : "0";
  if ("cursiva" in look) attrs.i = look.cursiva ? "1" : "0";
  if ("subrayado" in look) attrs.u = look.subrayado ? "sng" : "none";
  if (typeof look.tamano === "number") attrs.sz = String(Math.round(look.tamano * 100));
  const inner: Record<string, string> = {};
  if (look.color) inner["a:solidFill"] = `<a:solidFill><a:srgbClr val="${look.color}"/></a:solidFill>`;
  if (look.letra) inner["a:latin"] = `<a:latin typeface="${xmlText(String(look.letra))}"/>`;
  const algn = look.alinear ? ({ izquierda: "l", centro: "ctr", derecha: "r", justificado: "just" } as Record<string, string>)[String(look.alinear)] ?? bad("alinear es izquierda, centro, derecha o justificado") : null;
  for (const p of box.all("a:p")) {
    if (algn) {
      const own = p.child("a:pPr");
      if (own) e.setAttrs(own, { algn });
      else e.prepend(p, `<a:pPr algn="${algn}"/>`);
    }
    for (const r of p.kids("a:r")) {
      const own = r.child("a:rPr");
      const have = own ? own.children.map((x) => ({ name: x.name, xml: e.outer(x) })) : [];
      const keep = have.filter((x) => !(x.name in inner) && !(inner["a:solidFill"] && /Fill$/.test(x.name)));
      const all = [...keep, ...Object.entries(inner).map(([name, xml]) => ({ name, xml }))].sort((a, b) => RPR.indexOf(a.name) - RPR.indexOf(b.name));
      const a = Object.entries(attrs).reduce((s, [k, x]) => `${s.replace(new RegExp(`\\s${k}="[^"]*"`), "")} ${k}="${x}"`, own?.attrs ?? ' lang="es-CO"');
      const xml = `<a:rPr${a.replace(/\/$/, "")}>${all.map((x) => x.xml).join("")}</a:rPr>`;
      if (own) e.replace(own, xml);
      else e.prepend(r, xml);
    }
  }
}

// ---- tablas
function addCells(e: XmlEditor, frame: Node, v: Record<string, unknown>, bad: Bad): string {
  const rows = frame.all("a:tr");
  const blank = (c: Node, text: string) => {
    const body = c.child("a:txBody");
    const p = body?.kids("a:p")[0];
    const r = p?.kids("a:r")[0]?.child("a:rPr");
    const pPr = p?.child("a:pPr");
    const tc = c.child("a:tcPr");
    return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${pPr ? e.outer(pPr) : ""}${text ? `<a:r>${r ? e.outer(r) : '<a:rPr lang="es-CO"/>'}<a:t>${xmlText(text)}</a:t></a:r>` : ""}</a:p></a:txBody>${tc ? e.outer(tc) : "<a:tcPr/>"}</a:tc>`;
  };
  if (Array.isArray(v.filas)) {
    const list = v.filas as unknown[];
    const at = typeof v.lugar === "number" ? Math.min(Math.max(1, v.lugar - 1), rows.length) : rows.length;
    const model = rows[Math.max(Math.min(at - 1, rows.length - 1), Math.min(1, rows.length - 1))];
    const xml = list.map((r) => (Array.isArray(r) ? `<a:tr${model.attrs}>${model.kids("a:tc").map((c, j) => blank(c, String(r[j] ?? ""))).join("")}</a:tr>` : bad("«filas» es una lista de filas, cada una con sus celdas"))).join("");
    if (at >= rows.length) e.after(rows[rows.length - 1], xml);
    else e.before(rows[at], xml);
    return `tabla, ${list.length === 1 ? "se agregó una fila" : `se agregaron ${list.length} filas`}`;
  }
  const title = String((v.columna as { titulo?: unknown })?.titulo ?? v.columna);
  const data = Array.isArray(v.datos) ? v.datos : [];
  rows.forEach((r, i) => e.after(r.kids("a:tc").at(-1)!, blank(r.kids("a:tc").at(-1)!, i ? String(data[i - 1] ?? "") : title)));
  const cols = frame.all("a:gridCol");
  const w = cols.map((c) => Number(c.attr("w")));
  const total = w.reduce((a, b) => a + b, 0);
  const k = total / (total + w[w.length - 1]);
  cols.forEach((c, i) => e.setAttrs(c, { w: String(Math.round(w[i] * k)) }));
  e.after(cols[cols.length - 1], `<a:gridCol w="${Math.round(w[w.length - 1] * k)}"/>`);
  return `tabla, se agregó la columna «${short(title, 40)}»`;
}
function dropCells(e: XmlEditor, frame: Node, v: Record<string, unknown>, bad: Bad): string {
  const rows = frame.all("a:tr");
  const said: string[] = [];
  if (Array.isArray(v.filas)) {
    const list = [...new Set(v.filas.map(Number))];
    if (list.length >= rows.length) bad("se quedaría sin filas: quita la tabla completa");
    for (const r of list) e.remove(rows[r - 1] ?? bad(`la fila ${r} no existe (tiene ${rows.length})`));
    said.push(list.length === 1 ? `la fila ${list[0]}` : `${list.length} filas`);
  }
  if (Array.isArray(v.columnas)) {
    const heads = rows[0].kids("a:tc").map((c) => paras(e, c).join(" ").trim().toLowerCase());
    for (const raw of v.columnas.map(String)) {
      const named = heads.indexOf(raw.trim().toLowerCase());
      const j = named >= 0 ? named : /^[a-z]$/i.test(raw) ? raw.toUpperCase().charCodeAt(0) - 65 : -1;
      if (j < 0 || j >= heads.length) bad(`la columna «${raw}» no existe`);
      for (const r of rows) e.remove(r.kids("a:tc")[j]);
      e.remove(frame.all("a:gridCol")[j]);
      said.push(`la columna «${short(heads[j] || raw, 30)}»`);
    }
  }
  return `tabla, se quitó ${said.join(" y ")}`;
}

// ---- láminas
function place(pkg: Package, rid: string, near: string | null, before: boolean) {
  const e = pkg.commit(PRES);
  const list = e.find("p:sldIdLst")!;
  const ids = list.kids("p:sldId");
  const mine = ids.find((n) => n.attr("r:id") === rid)!;
  const xml = e.outer(mine);
  const to = ids.find((n) => n.attr("r:id") === near);
  e.remove(mine);
  if (!to) e.append(list, xml);
  else if (before) e.before(to, xml);
  else e.after(to, xml);
  pkg.commit(PRES);
}
function register(pkg: Package, part: string): string {
  pkg.addType(part, `${PML}.slide+xml`);
  const rid = pkg.addRel(PRES, "slide", part.slice("ppt/".length));
  const e = pkg.commit(PRES);
  const id = Math.max(255, ...e.root.all("p:sldId").map((n) => Number(n.attr("id")))) + 1;
  const xml = `<p:sldId id="${id}" r:id="${rid}"/>`;
  const list = e.find("p:sldIdLst");
  if (list) e.append(list, xml);
  else e.after(e.find("p:notesMasterIdLst") ?? e.find("p:sldMasterIdLst")!, `<p:sldIdLst>${xml}</p:sldIdLst>`);
  pkg.commit(PRES);
  return rid;
}
function dropSlide(pkg: Package, s: Slide) {
  const e = pkg.commit(PRES);
  const id = e.root.all("p:sldId").find((n) => n.attr("r:id") === s.rid)!;
  const num = id.attr("id");
  e.remove(id);
  // Las secciones con nombre guardan la lista de sus láminas: si queda una que no existe, PowerPoint repara el archivo.
  for (const n of e.root.all("p14:sldId")) if (n.attr("id") === num) e.remove(n);
  for (const n of e.root.all("p:sld").filter((x) => x.attr("r:id") === s.rid)) e.remove(n);
  pkg.commit(PRES);
  for (const n of notesOf(pkg, s.part)) (pkg.drop(n), pkg.dropType(n), dropRels(pkg, n));
  pkg.drop(s.part);
  pkg.dropType(s.part);
  dropRels(pkg, s.part);
  pkg.dropRel(PRES, s.rid);
}
const dropRels = (pkg: Package, part: string) => {
  const r = part.replace(/([^/]+)$/, "_rels/$1.rels");
  if (pkg.has(r)) pkg.drop(r);
};
const notesOf = (pkg: Package, part: string) => pkg.rels(part).filter((r) => r.type === "notesSlide").map((r) => r.part);

function copySlide(pkg: Package, from: Slide, near: Slide, before: boolean): string {
  const part = pkg.fresh("ppt/slides/slide", "xml");
  pkg.write(part, pkg.commit(from.part).src);
  const rels = from.part.replace(/([^/]+)$/, "_rels/$1.rels");
  if (pkg.has(rels)) {
    const e = pkg.commit(rels);
    let xml = e.src;
    // Las notas apuntan a su lámina y una gráfica a sus datos: la copia lleva las suyas.
    for (const n of e.root.all("Relationship").reverse()) {
      const type = n.attr("Type")?.split("/").pop();
      if (type === "notesSlide") xml = xml.slice(0, n.start) + xml.slice(n.end);
      if (type === "chart") {
        const old = resolvePart(from.part, n.attr("Target")!);
        const chart = pkg.fresh("ppt/charts/chart", "xml");
        pkg.write(chart, pkg.bytes(old)!);
        pkg.addType(chart, "application/vnd.openxmlformats-officedocument.drawingml.chart+xml");
        const own = old.replace(/([^/]+)$/, "_rels/$1.rels");
        if (pkg.has(own)) pkg.write(chart.replace(/([^/]+)$/, "_rels/$1.rels"), pkg.bytes(own)!);
        xml = xml.slice(0, n.start) + e.outer(n).replace(/Target="[^"]*"/, `Target="../charts/${chart.split("/").pop()}"`) + xml.slice(n.end);
      }
    }
    pkg.write(part.replace(/([^/]+)$/, "_rels/$1.rels"), xml);
  }
  place(pkg, register(pkg, part), near.rid, before);
  return part;
}

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const GROUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const line = (t: string) => `<a:p>${t ? `<a:r><a:rPr lang="es-CO" dirty="0"/><a:t>${xmlText(t)}</a:t></a:r>` : ""}</a:p>`;

/** Una lámina nueva con el diseño de la plantilla que le toca; su título y su texto van en los marcadores. */
function addSlide(pkg: Package, f: Fragment, near: Slide | null, before: boolean): string {
  const s = f.slide!;
  const all = layouts(pkg);
  if (!all.length) throw new EditError("la presentación no tiene diseños");
  const l = pickLayout(all, s.layout);
  let id = 1;
  const holder = (n: Node, lines: string[]) => {
    const ph = n.all("p:ph")[0];
    return `<p:sp><p:nvSpPr><p:cNvPr id="${++id}" name="${xmlText(n.all("p:cNvPr")[0]?.attr("name") ?? "Texto")}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph${ph.attrs.replace(/\/$/, "")}/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr><a:normAutofit/></a:bodyPr><a:lstStyle/>${lines.map(line).join("")}</p:txBody></p:sp>`;
  };
  const body = l.body[0];
  const text = s.lines.length && body ? holder(body, s.lines) : "";
  const part = pkg.fresh("ppt/slides/slide", "xml");
  pkg.write(part, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:sld ${NS}><p:cSld><p:spTree>${GROUP}${l.title ? holder(l.title, s.titulo.split("\n")) : ""}${text}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`);
  pkg.addRel(part, "slideLayout", `../slideLayouts/${l.part.split("/").pop()}`);
  const rid = register(pkg, part);
  if (near) place(pkg, rid, near.rid, before);
  if (f.body) paste(pkg, part, f);
  if (s.notas) setNotes(pkg, part, s.notas);
  return part;
}

/** Pega piezas en una lámina, con sus partes y relaciones. */
function paste(pkg: Package, part: string, f: Fragment) {
  const ids = new Map<string, string>();
  for (const p of f.parts) {
    const dot = p.name.lastIndexOf(".");
    const name = pkg.fresh(p.name.slice(0, dot).replace(/\d+$/, ""), p.name.slice(dot + 1));
    ids.set(p.name, name);
    pkg.write(name, p.bytes);
    if (p.override) pkg.addType(name, p.type);
    else pkg.addType(p.name.slice(dot + 1), p.type);
  }
  for (const r of f.rels) {
    const from = r.from ? ids.get(r.from)! : part;
    const own = ids.get(r.target);
    const id = pkg.addRel(from, r.type, own ? `../${own.slice("ppt/".length)}` : r.target, r.external);
    if (!r.from) ids.set(r.id, id);
  }
  const e = pkg.commit(part);
  let top = Math.max(1, ...[...e.src.matchAll(/<p:cNvPr id="(\d+)"/g)].map((m) => Number(m[1])));
  const xml = f.body.replace(/r:(id|embed)="([^"]+)"/g, (m, k: string, id: string) => (ids.has(id) ? `r:${k}="${ids.get(id)}"` : m)).replace(/<p:cNvPr id="\d+"/g, () => `<p:cNvPr id="${++top}"`);
  // Los enlaces de un diagrama nombran a sus formas por id: se corren igual que ellas.
  const old = [...f.body.matchAll(/<p:cNvPr id="(\d+)"/g)].map((m) => m[1]);
  const base = top - old.length;
  const linked = xml.replace(/<a:(stCxn|endCxn) id="(\d+)"/g, (m, k: string, id: string) => (old.includes(id) ? `<a:${k} id="${base + old.indexOf(id) + 1}"` : m));
  e.append(e.find("p:spTree")!, linked);
  pkg.commit(part);
}

function setNotes(pkg: Package, part: string, text: string) {
  const own = notesOf(pkg, part)[0];
  if (own) {
    const e = pkg.commit(own);
    const sp = e.root.all("p:sp").find((s) => s.all("p:ph")[0]?.attr("type") === "body");
    if (sp?.child("p:txBody")) {
      setText(e, sp.child("p:txBody")!, text);
      pkg.commit(own);
      return;
    }
  }
  let master = pkg.rels(PRES).find((r) => r.type === "notesMaster")?.part;
  if (!master) {
    const theme = pkg.rels(PRES).find((r) => r.type === "theme")?.part ?? pkg.rels(pkg.rels(PRES).find((r) => r.type === "slideMaster")!.part).find((r) => r.type === "theme")!.part;
    const copy = pkg.fresh("ppt/theme/theme", "xml");
    pkg.write(copy, pkg.bytes(theme)!);
    pkg.addType(copy, "application/vnd.openxmlformats-officedocument.theme+xml");
    master = "ppt/notesMasters/notesMaster1.xml";
    const size = `<a:off x="685800" y="4343400"/><a:ext cx="5486400" cy="4114800"/>`;
    pkg.write(master, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:notesMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${GROUP}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Lámina"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg" idx="2"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="685800" y="1143000"/><a:ext cx="5486400" cy="3086100"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notas"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" sz="quarter" idx="3"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm>${size}</a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="es-CO"/></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/></p:notesMaster>`);
    pkg.addType(master, `${PML}.notesMaster+xml`);
    pkg.addRel(master, "theme", `../theme/${copy.split("/").pop()}`);
    const id = pkg.addRel(PRES, "notesMaster", "notesMasters/notesMaster1.xml");
    const e = pkg.commit(PRES);
    e.after(e.find("p:sldMasterIdLst")!, `<p:notesMasterIdLst><p:notesMasterId r:id="${id}"/></p:notesMasterIdLst>`);
    pkg.commit(PRES);
  }
  const n = pkg.fresh("ppt/notesSlides/notesSlide", "xml");
  pkg.write(n, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:notes ${NS}><p:cSld><p:spTree>${GROUP}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Lámina"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notas"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${text.split("\n").map(line).join("")}</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`);
  pkg.addType(n, `${PML}.notesSlide+xml`);
  pkg.addRel(n, "notesMaster", `../notesMasters/${master.split("/").pop()}`);
  pkg.addRel(n, "slide", `../slides/${part.split("/").pop()}`);
  pkg.addRel(part, "notesSlide", `../notesSlides/${n.split("/").pop()}`);
}

/** Deja solo la plantilla: sus diseños y su tema, sin las láminas de ejemplo. Se llama después de agregar las nuevas. */
export function keepOnly(pkg: Package, added: number) {
  const all = slidesOf(pkg);
  for (const s of all.slice(0, all.length - added)) dropSlide(pkg, s);
}
export const slideCount = (pkg: Package) => slidesOf(pkg).length;

/** Una plantilla (.potx) se entrega como presentación. */
export function asPresentation(pkg: Package) {
  const e = pkg.commit("[Content_Types].xml");
  for (const o of e.root.all("Override")) if (o.attr("PartName") === `/${PRES}`) e.setAttrs(o, { ContentType: `${PML}.presentation.main+xml` });
  pkg.commit("[Content_Types].xml");
}

// ---- esquema
export function outlinePowerPoint(pkg: Package, o: { full?: boolean; only?: string } = {}): string[] {
  const out: string[] = [];
  for (const s of slidesOf(pkg)) {
    if (o.only && o.only !== s.ref) continue;
    const e = pkg.commit(s.part);
    const title = titleOf(pkg, s);
    out.push(`${s.ref} lámina${title ? ` «${o.full ? title : short(title, 80)}»` : " sin título"}${notesOf(pkg, s.part).length ? ", con notas" : ""}`);
    const rels = new Map(pkg.rels(s.part).map((r) => [r.id, r.part]));
    for (const x of shapes(e)) {
      if (x.kind === "titulo") continue;
      if (x.kind === "texto") {
        const text = textOf(e, x.node).trim();
        if (text) out.push(`${s.ref}.${x.ref} texto: ${o.full ? text.replace(/\n/g, " / ") : short(text.replace(/\n/g, " / "), 80)}`);
      } else if (x.kind === "tabla") {
        const rows = x.node.all("a:tr").map((r) => r.kids("a:tc").map((c) => paras(e, c).join(" ")));
        out.push(`${s.ref}.${x.ref} tabla, ${rows.length} filas (${short((rows[0] ?? []).join(", "), 100)})`);
        if (o.full) rows.forEach((r, i) => out.push(`  ${i + 1}: ${r.join(" | ")}`));
      } else if (x.kind === "grafica") {
        const part = rels.get(x.node.all("c:chart")[0].attr("r:id") ?? "");
        out.push(`${s.ref}.${x.ref} ${part ? describeChart(pkg, part) : "gráfica"}`);
      } else out.push(`${s.ref}.${x.ref} ${x.kind === "imagen" ? "imagen" : "dibujo"}`);
    }
    if (o.full) for (const n of notesOf(pkg, s.part)) {
      const ne = pkg.commit(n);
      const body = ne.root.all("p:sp").find((x) => x.all("p:ph")[0]?.attr("type") === "body");
      if (body) out.push(`  notas: ${textOf(ne, body).replace(/\n/g, " / ")}`);
    }
  }
  return out;
}

/** Lo que hace falta saber para armar piezas que encajen: el tamaño, el lugar del contenido y lo que ya ocupa cada lámina. */
export function deckInfo(pkg: Package) {
  const all = layouts(pkg);
  const size = slideSize(pkg);
  // Sin cuerpo en «solo título», el contenido va donde lo pone «título y contenido».
  const frame = all.length ? pickLayout(all, "texto").frame : { x: 48, y: 110, w: size.w - 96, h: size.h - 150 };
  return {
    size,
    frame,
    slides: slidesOf(pkg).map((s) => {
      const e = pkg.commit(s.part);
      const layout = pkg.rels(s.part).find((r) => r.type === "slideLayout")?.part;
      const own = all.find((l) => l.part === layout);
      return { ref: s.ref, frame: own?.frame ?? frame, used: shapes(e).flatMap((x) => (x.kind === "texto" && !textOf(e, x.node).trim() ? [] : [frameOf(x.node) ?? (x.kind === "titulo" ? { x: 0, y: 0, w: size.w, h: own?.frame.y ?? 90 } : (own?.frame ?? frame))])) };
    }),
  };
}
export const deckCharts = (pkg: Package) =>
  slidesOf(pkg).flatMap((s) => {
    const rels = new Map(pkg.rels(s.part).map((r) => [r.id, r.part]));
    return shapes(pkg.commit(s.part)).flatMap((x) => {
      const part = x.kind === "grafica" ? rels.get(x.node.all("c:chart")[0].attr("r:id") ?? "") : undefined;
      return part ? [{ ref: `${s.ref}.${x.ref}`, ...chartParts(pkg, part) }] : [];
    });
  });

/** Las láminas con su título, sus puntos, su tabla o su gráfica y sus notas, para rehacerlas en otro formato. */
export function deckContent(pkg: Package): Content {
  const lost = { imagenes: 0, dibujos: 0 };
  const images: NonNullable<Content["images"]> = [];
  const diapositivas = slidesOf(pkg).flatMap((s, i): Array<Record<string, unknown>> => {
    const e = pkg.commit(s.part);
    const rels = new Map(pkg.rels(s.part).map((r) => [r.id, r.part]));
    const all = shapes(e);
    const puntos = all.filter((x) => x.kind === "texto").flatMap((x) => textOf(e, x.node).split("\n").map((t) => t.trim()).filter(Boolean));
    const out: Record<string, unknown> = { titulo: titleOf(pkg, s).slice(0, 120) || puntos[0]?.slice(0, 120) || `Lámina ${i + 1}` };
    const cover = i === 0 && puntos.length <= 3 && all.every((x) => x.kind === "titulo" || x.kind === "texto" || x.kind === "imagen");
    const visuals: Array<Record<string, unknown>> = [];
    for (const x of all) {
      if (x.kind === "tabla") {
        const rows = x.node.all("a:tr").map((r) => r.kids("a:tc").map((c) => paras(e, c).join(" ").trim()));
        const wide = Math.max(1, ...rows.map((r) => r.length));
        visuals.push({ tabla: { columnas: Array.from({ length: wide }, (_, j) => ({ titulo: rows[0]?.[j] || `Columna ${j + 1}` })), filas: rows.slice(1).map((r) => Array.from({ length: wide }, (_, j) => (/^-?\d+(\.\d+)?$/.test(r[j] ?? "") ? Number(r[j]) : r[j] || null))) } });
      } else if (x.kind === "grafica") {
        const part = rels.get(x.node.all("c:chart")[0].attr("r:id") ?? "");
        const g = part && chartSpec(pkg, part);
        if (g) visuals.push({ grafica: g });
        else lost.dibujos++;
      } else if (x.kind === "imagen") {
        const image = takeImage(pkg, rels.get(x.node.all("a:blip")[0]?.attr("r:embed") ?? ""), images);
        if (image) visuals.push({ imagen: { archivo: image } });
        else lost.imagenes++;
      }
      else if (x.kind === "grupo") lost.dibujos++;
    }
    if (cover) return [{ diseno: "portada", ...out, ...visuals[0], ...(puntos.length ? { subtitulo: puntos.join(" · ").slice(0, 200) } : {}) }];
    const note = notesOf(pkg, s.part)[0];
    if (note) {
      const ne = pkg.commit(note);
      const body = ne.root.all("p:sp").find((x) => x.all("p:ph")[0]?.attr("type") === "body");
      const text = body ? textOf(ne, body).trim() : "";
      if (text) out.notas = text.slice(0, 4_000);
    }
    // Una lámina de Linky lleva un solo visual: los demás siguen en la de al lado, con el mismo título.
    return [{ ...out, ...(puntos.length ? { puntos: puntos.slice(0, 12).map((t) => t.slice(0, 300)) } : {}), ...visuals[0] }, ...visuals.slice(1).map((v) => ({ titulo: out.titulo, ...v }))];
  });
  return { diapositivas, images, lost: [...(lost.imagenes ? [`${lost.imagenes} imágenes`] : []), ...(lost.dibujos ? [`${lost.dibujos} dibujos`] : [])] };
}
