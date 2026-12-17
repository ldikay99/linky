/**
 * Cambios en un Word que subió la persona, sin tocar lo demás: cada párrafo, tabla e imagen tiene su referencia (p3, t1, i2) y lo
 * nuevo copia el formato de lo que tiene al lado. Corre en el hilo aislado (ver worker.ts).
 */
import { chartParts, describeChart, setChart } from "./charts.ts";
import { chartSpec, takeImage, type Content } from "./content.ts";
import { EditError, type Package } from "./package.ts";
import { applyFormat, cellRef, quote, runSegments, short, spliceText, xmlText, type Change, type Fragment, type Look } from "./common.ts";
import type { Node, XmlEditor } from "./xmlEdit.ts";

const DOC = "word/document.xml";
/** Marca temporal con la referencia de cada pieza: así «p12» sigue siendo el mismo párrafo aunque se agregue algo antes. */
const MARK = /\sdata-linky="[^"]*"/g;

const textOf = (e: XmlEditor, p: Node) => p.all("w:t", "w:txbxContent").map((t) => e.text(t)).join("");
const styleOf = (p: Node) => p.child("w:pPr")?.child("w:pStyle")?.attr("w:val");

/** Los estilos por su nombre de siempre: en un Word en español «heading 1» se guarda como «Ttulo1». */
function styles(pkg: Package): Map<string, { id: string; name: string }> {
  const out = new Map<string, { id: string; name: string }>();
  if (!pkg.has("word/styles.xml")) return out;
  for (const s of pkg.xml("word/styles.xml").root.all("w:style")) {
    const [id, name] = [s.attr("w:styleId"), s.child("w:name")?.attr("w:val")];
    if (id && name) out.set(name.toLowerCase(), { id, name }), out.set(`#${id}`, { id, name });
  }
  return out;
}
const headingLevel = (name?: string) => Number(/^(?:heading|título|titulo) (\d)$/i.exec(name ?? "")?.[1] ?? (/^(?:title|título|titulo)$/i.test(name ?? "") ? 0.5 : 0));

/** Un punto de lista lo es por su numeración propia o por su estilo («List Bullet»). */
const isItem = (p: Node, names: ReturnType<typeof styles>) => Boolean(p.child("w:pPr")?.child("w:numPr")) || /^list (bullet|number)/i.test(names.get(`#${styleOf(p) ?? ""}`)?.name ?? "");

/** Pone la marca a cada pieza del cuerpo. */
function mark(pkg: Package) {
  const e = pkg.xml(DOC);
  const body = e.find("w:body");
  if (!body) throw new EditError("el Word no tiene contenido");
  let [p, t, i, g] = [0, 0, 0, 0];
  const visit = (parent: Node) => {
    for (const n of parent.children) {
      if (n.name === "w:p") e.setAttrs(n, { "data-linky": `p${++p}` });
      else if (n.name === "w:tbl") e.setAttrs(n, { "data-linky": `t${++t}` });
      else if (n.name === "w:sdt" || n.name === "w:sdtContent") visit(n);
    }
  };
  visit(body);
  pkg.commit(DOC);
  const again = pkg.xml(DOC);
  for (const d of again.root.all("w:drawing")) if (d.all("c:chart").length) again.setAttrs(d, { "data-linky": `g${++g}` });
  else if (d.all("a:blip").length) again.setAttrs(d, { "data-linky": `i${++i}` });
  pkg.commit(DOC);
}
function unmark(pkg: Package) {
  const src = pkg.commit(DOC).src;
  pkg.write(DOC, src.replace(MARK, ""));
}
function byRef(pkg: Package, ref: string): Node | undefined {
  const e = pkg.commit(DOC);
  const hit = e.root.all("w:p").concat(e.root.all("w:tbl"), e.root.all("w:drawing")).find((n) => n.attr("data-linky") === ref);
  return hit;
}

const chartOf = (pkg: Package, d: Node) => pkg.rels(DOC).find((r) => r.id === d.all("c:chart")[0]?.attr("r:id"))?.part;
/** Las gráficas del documento con sus datos, para rehacer una con otro tipo. */
export const wordCharts = (pkg: Package) =>
  pkg
    .commit(DOC)
    .root.all("w:drawing")
    .filter((d) => d.all("c:chart").length)
    .flatMap((d, i) => {
      const part = chartOf(pkg, d);
      return part ? [{ ref: `g${i + 1}`, ...chartParts(pkg, part) }] : [];
    });
/** Ancho del texto en puntos: lo nuevo no se sale de los márgenes. */
export function wordWidth(pkg: Package): number {
  const s = pkg.commit(DOC).root.all("w:sectPr").at(-1);
  const [size, mar] = [s?.child("w:pgSz"), s?.child("w:pgMar")];
  const n = (x: string | undefined, d: number) => (Number.isFinite(Number(x)) && x ? Number(x) : d);
  const cols = n(s?.child("w:cols")?.attr("w:num"), 1);
  return Math.max(120, (n(size?.attr("w:w"), 12240) - n(mar?.attr("w:left"), 1440) - n(mar?.attr("w:right"), 1440)) / 20 / cols);
}

function grid(tbl: Node): Node[][] {
  return tbl.kids("w:tr").map((r) => r.children.flatMap((c) => (c.name === "w:tc" ? [c] : c.name === "w:sdt" ? c.all("w:tc", "w:tc") : [])));
}
const cellText = (e: XmlEditor, c: Node) => c.all("w:p", "w:tbl").map((p) => textOf(e, p)).join("\n");

/** El documento en pocas líneas, con la referencia de cada pieza. */
export function outlineWord(pkg: Package, o: { full?: boolean } = {}): string[] {
  mark(pkg);
  const e = pkg.xml(DOC);
  const names = styles(pkg);
  const out: string[] = [];
  for (const n of e.root.all("w:p", "w:txbxContent").concat(e.root.all("w:tbl")).filter((x) => x.attr("data-linky")).sort((a, b) => a.start - b.start)) {
    const ref = n.attr("data-linky")!;
    if (n.name === "w:tbl") {
      const g = grid(n);
      out.push(`${ref} tabla, ${g.length} filas (${short((g[0] ?? []).map((c, j) => `${String.fromCharCode(65 + j)} ${cellText(e, c).replace(/\s+/g, " ")}`).join(", "), 160)})`);
      if (o.full) for (const [i, r] of g.entries()) out.push(`  ${i + 1}: ${r.map((c) => cellText(e, c).replace(/\s+/g, " ")).join(" | ")}`);
    } else {
      const text = textOf(e, n).replace(/\s+/g, " ").trim();
      const level = headingLevel(names.get(`#${styleOf(n) ?? ""}`)?.name);
      if (text) out.push(`${ref} ${level ? (level < 1 ? "título" : `título ${level}`) : isItem(n, names) ? "punto" : "párrafo"}: ${o.full ? text : short(text, 70)}`);
    }
    for (const d of n.all("w:drawing")) {
      const id = d.attr("data-linky");
      if (!id) continue;
      const alt = d.all("wp:docPr")[0]?.attr("descr");
      const chart = id.startsWith("g") ? chartOf(pkg, d) : undefined;
      out.push(`${id} ${chart ? describeChart(pkg, chart) : `imagen${alt ? ` «${short(alt, 40)}»` : ""}`} en ${ref}`);
    }
  }
  unmark(pkg);
  return out;
}

export function editWord(pkg: Package, changes: Change[], fragments: Array<Fragment | null>): string[] {
  mark(pkg);
  const done: string[] = [];
  changes.forEach((c, at) => {
    const bad = (why: string): never => {
      throw new EditError(`cambio ${at + 1} (${c.accion}): ${why}`);
    };
    const e = pkg.commit(DOC);
    const v = c.valores ?? {};
    const find = (raw?: string): Node => {
      const ref = (raw ?? "").trim().toLowerCase();
      const hit = byRef(pkg, ref);
      if (hit) return hit;
      const blocks = e.root.all("w:p").filter((p) => p.attr("data-linky") && textOf(e, p).trim().toLowerCase() === ref);
      if (blocks.length === 1) return blocks[0];
      return bad(`no existe «${raw ?? ""}». documento_leer da las referencias de este Word (p1, p2… los párrafos, t1… las tablas, i1… las imágenes)`);
    };
    const name = (n: Node) => (n.name === "w:tbl" ? `Tabla ${n.attr("data-linky")!.slice(1)}` : n.name === "w:drawing" ? `${n.attr("data-linky")!.startsWith("g") ? "Gráfica" : "Imagen"} ${n.attr("data-linky")!.slice(1)}` : `Párrafo ${quote(short(textOf(e, n), 40))}`);

    if (c.accion === "reemplazar") {
      if (!c.buscar) bad("falta «buscar»");
      const n = replaceEverywhere(pkg, c.en ? [find(c.en)] : null, c.buscar!, c.reemplazo ?? "");
      if (!n) bad(`no aparece «${short(c.buscar!, 60)}»`);
      done.push(`«${short(c.buscar!, 40)}» → «${short(c.reemplazo ?? "", 40)}» (${n} ${n === 1 ? "vez" : "veces"})`);
      return;
    }
    if (c.accion === "mover") {
      const [a, b] = [find(c.en), find(c.a)];
      if (a === b) bad("ya está ahí");
      const said = `${name(a)}: se movió ${c.antes ? "antes" : "después"} de ${name(b)}`;
      const block = (n: Node) => (n.name === "w:drawing" ? (n.up("w:p") ?? n) : n);
      const xml = e.outer(block(a));
      e.remove(block(a));
      if (c.antes) e.before(block(b), xml);
      else e.after(block(b), xml);
      done.push(said);
      return;
    }
    if (c.accion === "agregar") {
      done.push(add(pkg, c, fragments[at], c.en ? find(c.en) : null, bad));
      return;
    }
    const n = find(c.en);
    if (c.accion === "quitar") {
      if (n.name === "w:tbl" && (v.filas || v.columnas)) {
        done.push(dropFromTable(e, n, v, name(n), bad));
        return;
      }
      done.push(`${name(n)}: se quitó`);
      if (n.name === "w:drawing") {
        e.remove(n.up("w:r") ?? n);
        return;
      }
      // Un párrafo que cierra una sección guarda su tamaño de página: se vacía, no se borra.
      const sect = n.child("w:pPr")?.child("w:sectPr");
      if (sect) for (const r of n.children.filter((x) => x.name !== "w:pPr")) e.remove(r);
      else e.remove(n);
      return;
    }
    if (c.accion === "celdas") {
      const t = n.name === "w:tbl" ? n : bad(`${name(n)} no es una tabla`);
      const g = grid(t);
      for (const [raw, value] of Object.entries((v.celdas as Record<string, unknown>) ?? v)) {
        const { col, row } = cellRef(raw) ?? bad(`«${raw}» no es una celda, por ejemplo B2`);
        const cell = g[row - 1]?.[col - 1] ?? bad(`${raw} no existe: la tabla tiene ${g.length} filas y ${g[0]?.length ?? 0} columnas`);
        const old = cellText(e, cell);
        setCell(e, cell, String(value ?? ""));
        done.push(`${name(t)}, ${raw.toUpperCase()}: de ${old.trim() ? short(old, 40) : "nada"} a ${short(String(value ?? "nada"), 40)}`);
      }
      return;
    }
    if (c.accion === "poner") {
      const chart = n.name === "w:drawing" && n.attr("data-linky")!.startsWith("g") ? chartOf(pkg, n) : undefined;
      if (chart) {
        const said = setChart(pkg, chart, v, fragments[at], name(n), bad);
        if (typeof v.ancho === "number" || typeof v.alto === "number") said.push(...setImage(pkg, pkg.commit(DOC), byRef(pkg, n.attr("data-linky")!)!, v, null, name(n), bad));
        done.push(...(said.length ? said : bad("en una gráfica se cambia titulo, grafica, colores, etiquetas, leyenda, ancho o alto")));
        return;
      }
      if (n.name === "w:drawing") {
        done.push(...setImage(pkg, e, n, v, fragments[at], name(n), bad));
        return;
      }
      if (n.name === "w:tbl") bad("en una tabla usa celdas, o agregar y quitar filas o columnas");
      const before = textOf(e, n);
      if (typeof v.texto === "string") {
        setParagraph(e, n, v.texto);
        pkg.commit(DOC);
        done.push(`Párrafo: de ${quote(short(before, 50))} a ${quote(short(v.texto, 50))}`);
      }
      const look: Look = v;
      const keys = ["negrita", "cursiva", "subrayado", "color", "tamano", "alinear", "estilo", "letra"].filter((k) => k in look);
      if (keys.length) {
        const ed = pkg.commit(DOC);
        const p = byRef(pkg, n.attr("data-linky")!)!;
        formatParagraph(pkg, ed, p, look, bad);
        done.push(`${name(n)}: ${keys.map((k) => `${k === "tamano" ? "tamaño" : k} ${look[k] === true ? "sí" : look[k] === false ? "no" : (look[`${k}Dicho`] ?? look[k])}`).join(", ")}`);
      } else if (typeof v.texto !== "string") bad("en un párrafo se cambia texto, negrita, cursiva, subrayado, color, tamano, letra, alinear o estilo");
      return;
    }
    bad("esa acción no sirve en un Word");
  });
  unmark(pkg);
  return done;
}

// ---- texto
const run = (rPr: string, text: string) =>
  text
    .split("\n")
    .map((line, i) => `<w:r>${rPr}${i ? "<w:br/>" : ""}<w:t xml:space="preserve">${xmlText(line)}</w:t></w:r>`)
    .join("");

/** El texto nuevo de un párrafo con el formato del primero que tenía; imágenes, marcadores y campos se quedan. */
function setParagraph(e: XmlEditor, p: Node, text: string) {
  const runs = p.all("w:r", "w:txbxContent").filter((r) => r.child("w:t"));
  const rPr = runs[0]?.child("w:rPr") ?? p.child("w:pPr")?.child("w:rPr");
  const xml = run(rPr ? e.outer(rPr).replace(/<w:rPrChange[\s\S]*?<\/w:rPrChange>/g, "") : "", text);
  if (!runs.length) {
    e.append(p, xml);
    return;
  }
  e.replace(runs[0], xml);
  for (const r of runs.slice(1)) e.remove(r);
}

function setCell(e: XmlEditor, cell: Node, text: string) {
  const [first, ...rest] = cell.kids("w:p");
  if (!first) return;
  setParagraph(e, first, text);
  for (const p of rest) e.remove(p);
}

/** Reemplaza en el cuerpo, los encabezados, los pies y las notas, aunque el texto esté partido en varios tramos de formato. */
function replaceEverywhere(pkg: Package, only: Node[] | null, from: string, to: string): number {
  const parts = only ? [DOC] : pkg.names().filter((n) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(n));
  const run = (exact: boolean) => {
    let n = 0;
    for (const part of parts) {
      const e = pkg.commit(part);
      const scope = only ? only.flatMap((x) => (x.name === "w:p" ? [byRef(pkg, x.attr("data-linky")!)!] : byRef(pkg, x.attr("data-linky")!)!.all("w:p"))) : e.root.all("w:p");
      for (const p of scope) {
        const segs = runSegments(e, p.all("w:t", "w:p"));
        n += spliceText(e, segs, from, to, exact, (t) => `<w:t xml:space="preserve">${xmlText(t)}</w:t>`);
      }
      pkg.commit(part);
    }
    return n;
  };
  return run(true) || run(false);
}

// ---- formato
const JC: Record<string, string> = { izquierda: "left", centro: "center", derecha: "right", justificado: "both" };
/** Orden que pide el formato para las propiedades de un tramo y de un párrafo. */
const RPR = ["w:rStyle", "w:rFonts", "w:b", "w:bCs", "w:i", "w:iCs", "w:caps", "w:smallCaps", "w:strike", "w:dstrike", "w:outline", "w:shadow", "w:emboss", "w:imprint", "w:noProof", "w:snapToGrid", "w:vanish", "w:webHidden", "w:color", "w:spacing", "w:w", "w:kern", "w:position", "w:sz", "w:szCs", "w:highlight", "w:u", "w:effect", "w:bdr", "w:shd", "w:fitText", "w:vertAlign", "w:rtl", "w:cs", "w:em", "w:lang", "w:eastAsianLayout", "w:specVanish", "w:oMath", "w:rPrChange"];
const PPR = ["w:pStyle", "w:keepNext", "w:keepLines", "w:pageBreakBefore", "w:framePr", "w:widowControl", "w:numPr", "w:suppressLineNumbers", "w:pBdr", "w:shd", "w:tabs", "w:suppressAutoHyphens", "w:kinsoku", "w:wordWrap", "w:overflowPunct", "w:topLinePunct", "w:autoSpaceDE", "w:autoSpaceDN", "w:bidi", "w:adjustRightInd", "w:snapToGrid", "w:spacing", "w:ind", "w:contextualSpacing", "w:mirrorIndents", "w:suppressOverlap", "w:jc", "w:textDirection", "w:textAlignment", "w:textboxTightWrap", "w:outlineLvl", "w:divId", "w:cnfStyle", "w:rPr", "w:sectPr", "w:pPrChange"];

function formatParagraph(pkg: Package, e: XmlEditor, p: Node, look: Look, bad: (why: string) => never) {
  const run: Record<string, string | null> = {};
  if ("negrita" in look) Object.assign(run, { "w:b": look.negrita ? "<w:b/>" : '<w:b w:val="0"/>', "w:bCs": look.negrita ? "<w:bCs/>" : '<w:bCs w:val="0"/>' });
  if ("cursiva" in look) Object.assign(run, { "w:i": look.cursiva ? "<w:i/>" : '<w:i w:val="0"/>', "w:iCs": look.cursiva ? "<w:iCs/>" : '<w:iCs w:val="0"/>' });
  if ("subrayado" in look) run["w:u"] = look.subrayado ? '<w:u w:val="single"/>' : '<w:u w:val="none"/>';
  if (look.color) run["w:color"] = `<w:color w:val="${look.color}"/>`;
  if (look.tamano) Object.assign(run, { "w:sz": `<w:sz w:val="${Math.round(Number(look.tamano) * 2)}"/>`, "w:szCs": `<w:szCs w:val="${Math.round(Number(look.tamano) * 2)}"/>` });
  if (look.letra) run["w:rFonts"] = `<w:rFonts w:ascii="${xmlText(String(look.letra))}" w:hAnsi="${xmlText(String(look.letra))}" w:cs="${xmlText(String(look.letra))}"/>`;
  if (Object.keys(run).length) for (const r of p.all("w:r", "w:txbxContent")) applyFormat(e, r, "w:rPr", run, RPR);
  const para: Record<string, string | null> = {};
  if (look.alinear) para["w:jc"] = `<w:jc w:val="${JC[String(look.alinear)] ?? bad("alinear es izquierda, centro, derecha o justificado")}"/>`;
  if (look.estilo) {
    const all = styles(pkg);
    const want = String(look.estilo).toLowerCase();
    const level = /(\d)\s*$/.exec(want)?.[1];
    const s = all.get(want) ?? (level && /t[ií]tulo|heading/.test(want) ? all.get(`heading ${level}`) : /^(t[ií]tulo|title)$/.test(want) ? all.get("title") : /normal|p[aá]rrafo/.test(want) ? all.get("normal") : undefined);
    if (!s) bad(`este Word no tiene el estilo «${String(look.estilo)}»: tiene ${[...new Set([...all.values()].map((x) => x.name))].slice(0, 15).join(", ")}`);
    para["w:pStyle"] = `<w:pStyle w:val="${s!.id}"/>`;
  }
  if (Object.keys(para).length) applyFormat(e, p, "w:pPr", para, PPR);
}

// ---- agregar
function add(pkg: Package, c: Change, f: Fragment | null, near: Node | null, bad: (why: string) => never): string {
  const e = pkg.commit(DOC);
  const v = c.valores ?? {};
  const body = e.find("w:body")!;
  if (!f && near?.name === "w:tbl" && (Array.isArray(v.filas) || v.columna)) return addToTable(e, near, v, bad);
  const at = near && near.name === "w:drawing" ? near.up("w:p") : near;
  const put = (xml: string) => {
    if (at) c.antes ? e.before(at, xml) : e.after(at, xml);
    else {
      const last = body.children.at(-1);
      if (c.antes) e.prepend(body, xml);
      else if (last?.name === "w:sectPr") e.before(last, xml);
      else e.append(body, xml);
    }
  };
  if (f) {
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
      const own = ids.get(r.target);
      const id = pkg.addRel(r.from ? ids.get(r.from)! : DOC, r.type, own ? relative(r.from ? ids.get(r.from)! : DOC, own) : r.target, r.external);
      if (!r.from) ids.set(r.id, id);
      else if (r.id !== id) bad("no se pudo agregar la figura");
    }
    if (f.styles && pkg.has("word/styles.xml")) {
      const st = pkg.commit("word/styles.xml");
      const have = new Set(st.root.all("w:style").map((s) => s.attr("w:styleId")));
      const base = st.root.all("w:style").find((x) => x.attr("w:type") === "paragraph" && x.attr("w:default") === "1")?.attr("w:styleId") ?? "Normal";
      for (const [id, xml] of Object.entries(f.styles)) if (!have.has(id)) st.append(st.find("w:styles")!, xml.replace('w:val="Normal"', `w:val="${base}"`));
      pkg.commit("word/styles.xml");
    }
    // Los ids de los dibujos no se pueden repetir en todo el documento.
    let top = Math.max(0, ...e.root.all("wp:docPr").map((d) => Number(d.attr("id") ?? 0)), ...[...e.src.matchAll(/<wps:cNvPr id="(\d+)"/g)].map((m) => Number(m[1])));
    const xml = f.body.replace(/r:(id|embed)="([^"]+)"/g, (m, k: string, id: string) => (ids.has(id) ? `r:${k}="${ids.get(id)}"` : m)).replace(/<(wp:docPr|wps:cNvPr|pic:cNvPr) id="\d+"/g, (_, t: string) => `<${t} id="${++top}"`);
    declare(e, f.ns);
    put(xml);
    return f.said;
  }
  const text = typeof v.texto === "string" ? v.texto : typeof v.titulo === "string" && !v.tipo ? v.titulo : null;
  const items = Array.isArray(v.items) ? v.items.map(String) : null;
  if (text === null && !items) return bad("di qué se agrega: {\"tipo\": \"parrafo\", \"texto\"}, subtitulo, lista, tabla, grafica, diagrama, imagen o firmas");
  const heading = v.tipo === "subtitulo" || v.tipo === "titulo";
  const blocks = e.root.all("w:p").filter((p) => p.attr("data-linky"));
  const names = styles(pkg);
  const level = (p: Node) => headingLevel(names.get(`#${styleOf(p) ?? ""}`)?.name);
  const plain = (p: Node) => !level(p) && Boolean(textOf(e, p).trim()) && !isItem(p, names);
  const closest = (ok: (p: Node) => boolean) => {
    const from = at?.start ?? (c.antes ? 0 : e.src.length);
    return blocks.filter(ok).sort((a, b) => Math.abs(a.start - from) - Math.abs(b.start - from))[0];
  };
  // Lo nuevo se ve como lo de alrededor: copia el párrafo parecido más cercano.
  const model = heading ? closest((p) => level(p) >= 1) : items ? closest((p) => isItem(p, names)) : closest(plain);
  const pPr = model?.child("w:pPr");
  const rPr = model?.all("w:r").find((r) => r.child("w:t"))?.child("w:rPr");
  const props = pPr ? e.outer(pPr).replace(/<w:sectPr[\s\S]*?<\/w:sectPr>/g, "").replace(/<w:pageBreakBefore\/>/g, "") : "";
  const style = heading && !model ? names.get("heading 1") : undefined;
  const make = (t: string) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style.id}"/></w:pPr>` : props}${run(rPr ? e.outer(rPr) : heading && !style ? "<w:rPr><w:b/><w:sz w:val=\"28\"/></w:rPr>" : "", t)}</w:p>`;
  put(items ? items.map((t) => make(model ? t : `• ${t}`)).join("") : make(text!));
  return items ? `Lista de ${items.length} elementos: se agregó` : `${heading ? "Título" : "Párrafo"} ${quote(short(text!, 40))}: se agregó`;
}

/** Espacios de nombres que lo nuevo usa y la raíz todavía no declara. */
function declare(e: XmlEditor, ns: Record<string, string>) {
  const root = e.root.children.find((n) => n.name === "w:document")!;
  const missing = Object.entries(ns).filter(([k]) => root.attr(`xmlns:${k}`) === undefined);
  if (missing.length) e.setAttrs(root, Object.fromEntries(missing.map(([k, v]) => [`xmlns:${k}`, v])));
}

export function relative(from: string, to: string): string {
  const [a, b] = [from.split("/").slice(0, -1), to.split("/")];
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => ".."), ...b.slice(i)].join("/");
}

// ---- tablas
function addToTable(e: XmlEditor, t: Node, v: Record<string, unknown>, bad: (why: string) => never): string {
  const name = `Tabla ${t.attr("data-linky")!.slice(1)}`;
  const rows = t.kids("w:tr");
  const blank = (cell: Node, text: string) => {
    const src = e.outer(cell);
    const p = cell.kids("w:p")[0];
    if (!p) return src;
    const r = p.all("w:r").find((x) => x.child("w:t"));
    const [pPr, rPr, tcPr] = [p.child("w:pPr"), r?.child("w:rPr") ?? p.child("w:pPr")?.child("w:rPr"), cell.child("w:tcPr")];
    return `<w:tc>${tcPr ? e.outer(tcPr) : ""}<w:p>${pPr ? e.outer(pPr) : ""}${text ? run(rPr ? e.outer(rPr) : "", text) : ""}</w:p></w:tc>`;
  };
  if (v.columna) {
    const title = String((v.columna as { titulo?: unknown })?.titulo ?? v.columna);
    const data = Array.isArray(v.datos) ? v.datos : [];
    rows.forEach((r, i) => {
      const last = r.kids("w:tc").at(-1);
      if (last) e.after(last, blank(last, i ? String(data[i - 1] ?? "") : title));
    });
    // Los anchos se reparten para que la tabla no se salga de la página.
    const cols = t.child("w:tblGrid")?.kids("w:gridCol") ?? [];
    const widths = cols.map((c) => Number(c.attr("w:w") ?? 0));
    const total = widths.reduce((a, b) => a + b, 0);
    const next = [...widths, widths.at(-1) ?? 1500].map((w, _i, all) => Math.round((w / all.reduce((a, b) => a + b, 0)) * total));
    const grid = t.child("w:tblGrid");
    if (grid && total) {
      e.setInner(grid, next.map((w) => `<w:gridCol w:w="${w}"/>`).join(""));
      for (const r of rows) r.kids("w:tc").forEach((c, j) => { const w = c.child("w:tcPr")?.child("w:tcW"); if (w && w.attr("w:type") === "dxa" && j < next.length && r.kids("w:tc").length === widths.length) e.setAttrs(w, { "w:w": String(next[j]) }); });
    }
    return `${name}: se agregó la columna ${quote(short(title, 40))}`;
  }
  const list = v.filas as unknown[];
  const at = typeof v.lugar === "number" ? Math.min(Math.max(1, v.lugar - 1), rows.length) : rows.length;
  // Se copia una fila de datos, no la del encabezado; si hay que agregar al final y la última son totales, va antes.
  const model = rows[Math.min(Math.max(1, at - 1), rows.length - 1)] ?? bad("la tabla no tiene filas");
  const trPr = model.child("w:trPr");
  const xml = list.map((r) => (Array.isArray(r) ? `<w:tr>${trPr ? e.outer(trPr).replace(/<w:tblHeader[^>]*\/>/g, "") : ""}${model.kids("w:tc").map((c, j) => blank(c, String(r[j] ?? ""))).join("")}</w:tr>` : bad("«filas» es una lista de filas, cada una con sus celdas"))).join("");
  if (at >= rows.length) e.after(rows[rows.length - 1], xml);
  else e.before(rows[at], xml);
  return `${name}: ${list.length === 1 ? `se agregó la fila ${quote(short((list[0] as unknown[]).join(" · "), 50))}` : `se agregaron ${list.length} filas`}`;
}

function dropFromTable(e: XmlEditor, t: Node, v: Record<string, unknown>, name: string, bad: (why: string) => never): string {
  const rows = t.kids("w:tr");
  const said: string[] = [];
  if (Array.isArray(v.filas)) {
    const list = v.filas.map(Number);
    for (const r of list) e.remove(rows[r - 1] ?? bad(`la fila ${r} no existe (tiene ${rows.length})`));
    if (new Set(list).size >= rows.length) bad("se quedaría sin filas: quita la tabla completa");
    said.push(list.length === 1 ? `la fila ${list[0]}` : `${list.length} filas`);
  }
  if (Array.isArray(v.columnas)) {
    const heads = rows[0].kids("w:tc").map((c) => cellText(e, c).trim().toLowerCase());
    for (const raw of v.columnas.map(String)) {
      const j = /^[a-z]$/i.test(raw) ? raw.toUpperCase().charCodeAt(0) - 65 : heads.indexOf(raw.trim().toLowerCase());
      if (j < 0 || j >= heads.length) bad(`la columna «${raw}» no existe`);
      for (const r of rows) {
        const c = r.kids("w:tc")[j];
        if (c) e.remove(c);
      }
      const g = t.child("w:tblGrid")?.kids("w:gridCol")[j];
      if (g) e.remove(g);
      said.push(`la columna ${quote(heads[j] || raw)}`);
    }
  }
  return `${name}: se quitó ${said.join(" y ")}`;
}

// ---- imágenes
function setImage(pkg: Package, e: XmlEditor, d: Node, v: Record<string, unknown>, f: Fragment | null, name: string, bad: (why: string) => never): string[] {
  const out: string[] = [];
  const ext = d.all("wp:extent")[0];
  const size = { w: Number(ext?.attr("cx") ?? 0), h: Number(ext?.attr("cy") ?? 0) };
  if (f?.image) {
    const part = pkg.fresh("word/media/image", f.image.type);
    pkg.write(part, f.image.bytes);
    pkg.addType(f.image.type, `image/${f.image.type}`);
    const id = pkg.addRel(DOC, "image", relative(DOC, part));
    const blip = d.all("a:blip")[0];
    e.setAttrs(blip, { "r:embed": id });
    for (const x of blip.children) e.remove(x);
    const src = d.all("a:srcRect")[0];
    if (src) e.remove(src);
    // Mismo ancho; el alto sigue la proporción de la nueva.
    size.h = Math.round((size.w * f.image.height) / f.image.width);
    out.push(`${name}: se cambió por «${f.image.name}»`);
  }
  if (typeof v.ancho === "number") {
    const w = Math.round(v.ancho * 360_000);
    size.h = Math.round((size.h * w) / (size.w || w));
    size.w = w;
    out.push(`${name}: ancho ${v.ancho} cm`);
  }
  if (typeof v.alto === "number") {
    size.h = Math.round(v.alto * 360_000);
    out.push(`${name}: alto ${v.alto} cm`);
  }
  if (f?.image || "ancho" in v || "alto" in v) for (const x of [...d.all("wp:extent"), ...d.all("a:ext").filter((n) => n.attr("cx"))]) e.setAttrs(x, { cx: String(size.w), cy: String(size.h) });
  if (v.alinear) {
    const p = d.up("w:p");
    if (p) applyFormat(e, p, "w:pPr", { "w:jc": `<w:jc w:val="${JC[String(v.alinear)] ?? bad("alinear es izquierda, centro o derecha")}"/>` }, PPR);
    out.push(`${name}: a la ${v.alinear}`);
  }
  return out.length ? out : bad("en una imagen se cambia archivo, ancho, alto o alinear");
}

// ---- el contenido, para rehacerlo en otro formato
/** Un párrafo con su negrita, su cursiva y sus enlaces en el marcado que usa Linky. */
function rich(pkg: Package, e: XmlEditor, p: Node): string {
  const rels = new Map(pkg.rels(DOC).map((r) => [r.id, r]));
  const parts = p.all("w:r", "w:txbxContent").map((r) => {
    const on = (tag: string) => {
      const x = r.child("w:rPr")?.child(tag);
      return Boolean(x) && !/^(0|false|none)$/.test(x!.attr("w:val") ?? "");
    };
    const text = r.children.map((c) => (c.name === "w:t" ? e.text(c) : c.name === "w:tab" ? " " : c.name === "w:br" && c.attr("w:type") !== "page" ? "\n" : "")).join("");
    const link = rels.get(r.up("w:hyperlink")?.attr("r:id") ?? "");
    return { text, b: on("w:b"), i: on("w:i"), l: link?.external ? link.target : "" };
  });
  const merged = parts.reduce<typeof parts>((out, x) => {
    const last = out.at(-1);
    if (last && last.b === x.b && last.i === x.i && last.l === x.l) last.text += x.text;
    else out.push({ ...x });
    return out;
  }, []);
  const whole = merged.length === 1;
  return merged
    .map((x) => {
      const core = x.text.trim();
      if (!core || /[*[\]]/.test(core)) return x.text;
      const wrap = (s: string) => x.text.replace(core, () => s);
      if (x.l && /^https?:\/\//.test(x.l)) return wrap(`[${core}](${x.l})`);
      return whole ? x.text : x.b ? wrap(`**${core}**`) : x.i ? wrap(`*${core}*`) : x.text;
    })
    .join("")
    .trim();
}

export function wordContent(pkg: Package): Content {
  mark(pkg);
  const e = pkg.xml(DOC);
  const names = styles(pkg);
  const secciones: Array<{ titulo: string; bloques: unknown[] }> = [{ titulo: "", bloques: [] }];
  let titulo: string | undefined;
  const lost = { imagen: 0, dibujo: 0 };
  const images: NonNullable<Content["images"]> = [];
  const media = new Map(pkg.rels(DOC).map((r) => [r.id, r.part]));
  const now = () => secciones[secciones.length - 1].bloques;
  const formats = new Map<string, boolean>();
  if (pkg.has("word/numbering.xml")) {
    const n = pkg.xml("word/numbering.xml");
    const abs = new Map(n.root.all("w:abstractNum").map((a) => [a.attr("w:abstractNumId"), a.all("w:lvl")[0]?.child("w:numFmt")?.attr("w:val") !== "bullet"]));
    for (const x of n.root.all("w:num")) formats.set(x.attr("w:numId") ?? "", abs.get(x.child("w:abstractNumId")?.attr("w:val")) ?? false);
  }
  for (const n of e.root.all("w:p", "w:txbxContent").concat(e.root.all("w:tbl")).filter((x) => x.attr("data-linky")).sort((a, b) => a.start - b.start)) {
    if (n.name === "w:tbl") {
      const rows = grid(n).map((r) => r.map((c) => cellText(e, c).trim()));
      const wide = Math.max(0, ...rows.map((r) => r.length));
      if (!rows.length || !wide) continue;
      // Un número escrito en la tabla vuelve a ser número: así sirve en Excel y en una gráfica.
      const value = (s: string) => (/^-?\d+(\.\d+)?$/.test(s) && s.length < 16 ? Number(s) : s);
      now().push({ tipo: "tabla", columnas: Array.from({ length: wide }, (_, j) => ({ titulo: rows[0][j] || `Columna ${j + 1}` })), filas: rows.slice(1).map((r) => Array.from({ length: wide }, (_, j) => (r[j] ? value(r[j]) : null))) });
      continue;
    }
    const text = rich(pkg, e, n);
    const name = names.get(`#${styleOf(n) ?? ""}`)?.name;
    const level = headingLevel(name);
    const num = n.child("w:pPr")?.child("w:numPr")?.child("w:numId")?.attr("w:val") ?? (/^list (bullet|number)|^lista/i.test(name ?? "") ? "estilo" : undefined);
    const bare = text.replace(/\*\*|\*/g, "");
    if (text) {
      if (level === 0.5 && !titulo) titulo = bare.slice(0, 160);
      else if (level && level < 2) secciones.push({ titulo: bare.slice(0, 160), bloques: [] });
      else if (level) now().push({ tipo: "subtitulo", texto: bare.slice(0, 160) });
      else if (num && num !== "0") {
        const ordenada = formats.get(num) ?? /number/i.test(name ?? "");
        const last = now().at(-1) as { tipo?: string; items?: string[]; ordenada?: boolean } | undefined;
        if (last?.tipo === "lista" && last.ordenada === ordenada) last.items!.push(text);
        else now().push({ tipo: "lista", items: [text], ordenada });
      } else {
        const jc = n.child("w:pPr")?.child("w:jc")?.attr("w:val");
        now().push({ tipo: "parrafo", texto: text, ...(jc === "center" ? { alinear: "centro" } : jc === "right" || jc === "end" ? { alinear: "derecha" } : {}) });
      }
    }
    for (const d of n.all("w:drawing")) {
      const chart = d.all("c:chart").length ? chartOf(pkg, d) : undefined;
      const g = chart && chartSpec(pkg, chart);
      const blip = d.all("a:blip")[0];
      const image = blip && takeImage(pkg, media.get(blip.attr("r:embed") ?? ""), images);
      if (g) now().push({ tipo: "grafica", ...g });
      else if (image) {
        const jc = n.child("w:pPr")?.child("w:jc")?.attr("w:val");
        const cm = Number(d.all("wp:extent")[0]?.attr("cx") ?? 0) / 360_000;
        now().push({ tipo: "imagen", archivo: image, alinear: jc === "center" ? "centro" : jc === "right" || jc === "end" ? "derecha" : "izquierda", ...(cm >= 1 ? { ancho: Math.min(16, Math.round(cm * 10) / 10) } : {}) });
      } else if (blip) lost.imagen++;
      else lost.dibujo++;
    }
  }
  unmark(pkg);
  return { ...(titulo ? { titulo } : {}), secciones: secciones.filter((s) => s.titulo || s.bloques.length), images, lost: [...(lost.imagen ? [`${lost.imagen} ${lost.imagen === 1 ? "imagen" : "imágenes"}`] : []), ...(lost.dibujo ? [`${lost.dibujo} dibujos`] : []), ...(pkg.names().some((x) => /^word\/(header|footer)\d/.test(x)) ? ["encabezados y pies de página"] : []), ...(pkg.has("word/footnotes.xml") && /<w:footnote w:id="[1-9]/.test(pkg.xml("word/footnotes.xml").src) ? ["notas al pie"] : [])] };
}
