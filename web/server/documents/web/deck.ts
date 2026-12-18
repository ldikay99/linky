/**
 * Una presentación como un solo archivo HTML que abre sin internet. Mismo contenido que PowerPoint y PDF, pero no es un dibujo de la
 * lámina: es una página de verdad que se acomoda a cada pantalla (proyector, computador, tableta, celular derecho o acostado). El
 * contenido siempre entra escapado; el guion es fijo (script.ts) y la página lleva su propia política: nada sale ni entra de la red.
 */
import { contrast, inkOn, mix, readable } from "../../../shared/colors.js";
import { chartScene, onTheme, sceneToSvg } from "../../../shared/chartScene.js";
import { diagramAlt, diagramLetter, fitDiagram, type DiagramIR } from "../../../shared/diagram/index.js";
import { diagramScene } from "../../../shared/diagram/scene.js";
import { CROPS, DOC_TEXT, chartAlt, formatValue, parseInline, plain, type ChartIR, type DocIR, type ImageIR, type Lang, type SlideIR, type TableIR, type Theme } from "../../../shared/documents.js";
import { assetKey, type Assets } from "../images/index.js";
import { DECK_JS, hashOf } from "./script.js";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const SAFE_LINK = /^(https?:|mailto:|tel:)/i;

const WORDS = {
  es: { lamina: "Diapositiva {n} de {t}", antes: "Anterior", sigue: "Siguiente", notas: "Notas", orador: "Vista del orador", pantalla: "Pantalla completa", imprime: "Imprimir o guardar en PDF", luego: "Sigue", sin: "Esta diapositiva no tiene notas.", controles: "Controles de la presentación", que: "presentación" },
  en: { lamina: "Slide {n} of {t}", antes: "Previous", sigue: "Next", notas: "Notes", orador: "Speaker view", pantalla: "Full screen", imprime: "Print or save as PDF", luego: "Next", sin: "This slide has no notes.", controles: "Presentation controls", que: "presentation" },
} as const;

/** Tres tamaños de cada figura: la letra de una gráfica no sirve a la vez en un proyector y en un celular. */
type Shape = "amplia" | "baja" | "angosta";

class Deck {
  private ids = 0;
  private theme: Theme;
  private lang: Lang;
  constructor(
    private doc: DocIR,
    private assets: Assets,
  ) {
    this.theme = doc.tema;
    this.lang = doc.idioma;
  }

  inline(s: string): string {
    return parseInline(s)
      .map((r) => {
        const x = esc(r.t).replace(/\n/g, "<br>");
        if (r.l && SAFE_LINK.test(r.l)) return `<a href="${esc(r.l)}" target="_blank" rel="noopener noreferrer">${x}</a>`;
        return r.b ? `<strong>${x}</strong>` : r.i ? `<em>${x}</em>` : x;
      })
      .join("");
  }

  /** Un dibujo por forma de pantalla: se ve solo el que toca y los demás no existen para un lector de pantalla. */
  private variants(make: (shape: Shape) => { svg: string; min?: number; hint?: string }): string {
    const all = (["amplia", "baja", "angosta"] as const).map((s) => ({ s, ...make(s) }));
    return all
      .map(({ s, svg, min, hint }) => `${min && hint ? `<p class="pista v-${s}" aria-hidden="true">${hint} ↔</p>` : ""}<div class="v-${s}${min ? " corre" : ""}"${min ? ' tabindex="0"' : ""}>${svg.replace(/<svg\b([^>]*?) width="[^"]*" height="[^"]*"/, (_m, a: string) => `<svg${a}${min ? ` style="width:${min}px"` : ""}`)}</div>`)
      .join("");
  }

  private chart(c: ChartIR, half = false): string {
    const alt = chartAlt(c, this.lang);
    const n = c.categorias.length;
    const longest = Math.max(0, ...c.categorias.map((x) => x.length));
    // En una pantalla angosta, muchas columnas con nombres largos se leen acostadas.
    const upright = c.grafica === "columnas" && (n > 6 || (n > 4 && longest > 9));
    const tall: ChartIR = upright ? { ...c, grafica: "barras", ejeX: c.ejeX, ejeY: c.ejeY } : c;
    const size: Record<Shape, [number, number]> = { amplia: half ? [400, 250] : [540, 205], baja: half ? [300, 165] : [400, 145], angosta: [196, tall.grafica === "barras" ? Math.max(230, 70 + n * (c.apilada ? 22 : 14 * Math.max(1.6, c.series.length))) : 240] };
    return `<div class="figura">${this.variants((s) => ({ svg: sceneToSvg(onTheme(chartScene({ ...(s === "angosta" ? tall : c), ...(s === "baja" && n * c.series.length > 14 ? { etiquetas: false } : {}), ancho: undefined, alto: undefined }, size[s][0], size[s][1], this.lang), this.theme), alt) }))}</div>`;
  }

  /** Un mapa o un organigrama en una pantalla angosta se lee mejor como esquema: una rama debajo de otra, sin desplazarse. */
  private branches(g: DiagramIR): string | null {
    if (g.clase !== "mapa_mental" && g.clase !== "organigrama") return null;
    const kids = new Map<string, string[]>();
    const child = new Set<string>();
    for (const e of g.enlaces) if (!child.has(e.a)) (kids.set(e.de, [...(kids.get(e.de) ?? []), e.a]), child.add(e.a));
    const text = new Map(g.nodos.map((n) => [n.id, n.texto]));
    const roots = g.nodos.filter((n) => !child.has(n.id));
    if (!roots.length) return null;
    const seen = new Set<string>();
    const item = (id: string): string => {
      if (seen.has(id)) return "";
      seen.add(id);
      const own = (kids.get(id) ?? []).map(item).join("");
      return `<li><span>${this.inline(text.get(id) ?? "")}</span>${own ? `<ul>${own}</ul>` : ""}</li>`;
    };
    const all = roots.map((r) => item(r.id)).join("");
    return seen.size === g.nodos.length ? `<ul class="ramas">${all}</ul>` : null;
  }

  private diagram(g: DiagramIR): string {
    const alt = diagramAlt(g, this.lang);
    const room: Record<Shape, [number, number]> = { amplia: [760, 360], baja: [600, 210], angosta: [300, 560] };
    const px: Record<Shape, number> = { amplia: 1180, baja: 780, angosta: 350 };
    const outline = this.branches(g);
    const hint = this.lang === "es" ? "Desliza para ver todo" : "Swipe to see it all";
    return `<div class="figura">${this.variants((s) => {
      if (s === "angosta" && outline) return { svg: outline };
      // El mismo diagrama, acostado o de pie: se queda el que se lee más grande en esa pantalla. Si la persona eligió dirección, en una
      // pantalla ancha se respeta.
      const ways = g.direccion && s !== "angosta" ? [g] : [g, ...(["derecha", "abajo"] as const).map((direccion) => ({ ...g, direccion }))];
      const f = ways.map((x) => fitDiagram({ ...x, ancho: undefined, alto: undefined }, { w: room[s][0], h: room[s][1] }, { theme: this.theme, lang: this.lang, grow: 1.6 })).reduce((a, b) => (diagramLetter(b) > diagramLetter(a) * 1.05 ? b : a));
      // Letra que tendría en esa pantalla: si no se lee, el dibujo conserva su tamaño y se desplaza con el dedo.
      const letter = (diagramLetter(f) * px[s]) / room[s][0];
      const min = letter < (s === "amplia" ? 10.5 : 11.5) ? Math.round((f.w / room[s][0]) * px[s] * (12.5 / letter)) : undefined;
      return { svg: sceneToSvg(diagramScene(f.laid, this.theme.paper), alt), min, hint };
    })}</div>`;
  }

  private table(t: TableIR): string {
    // Con varias columnas, en una pantalla angosta cada fila pasa a ser una ficha con sus nombres: nada queda fuera ni se encoge.
    const cards = t.columnas.length > 3 || t.columnas.reduce((n, c, j) => n + Math.max(c.titulo.length, ...t.filas.slice(0, 40).map((r) => formatValue(r[j] ?? null, c.formato, c.decimales, this.lang).length)), 0) > 38;
    const side = { izquierda: "", centro: ' class="c"', derecha: ' class="d"' } as const;
    const head = t.columnas.map((c) => `<th scope="col" role="columnheader"${side[c.alinear]}>${this.inline(c.titulo)}</th>`).join("");
    const body = t.filas
      .map((r, i) => `<tr role="row"${t.totales && i === t.filas.length - 1 ? ' class="total"' : ""}>${t.columnas.map((c, j) => `<td role="cell"${side[c.alinear]} data-t="${esc(plain(c.titulo))}">${this.inline(formatValue(r[j] ?? null, c.formato, c.decimales, this.lang))}</td>`).join("")}</tr>`)
      .join("");
    return `<div class="tabla corre"><table role="table"${cards ? ' class="fichas"' : ""}${t.titulo ? ` aria-label="${esc(plain(t.titulo))}"` : ""}><thead role="rowgroup"><tr role="row">${head}</tr></thead><tbody role="rowgroup">${body}</tbody></table></div>`;
  }

  private image(i: ImageIR, full = false): string {
    const a = this.assets.get(assetKey(i.archivo));
    if (!a) return "";
    const ratio = full ? 0 : i.recorte ? CROPS[i.recorte] : i.ancho && i.alto ? i.ancho / i.alto : 0;
    const src = `data:image/${a.type};base64,${a.bytes.toString("base64")}`;
    const alt = esc(i.alt ?? i.pie ?? (this.lang === "es" ? "Imagen" : "Image"));
    const img = `<img src="${src}" alt="${alt}" width="${a.width}" height="${a.height}"${i.recorte === "circulo" ? ' class="redonda"' : ""}${ratio ? ` style="aspect-ratio:${ratio.toFixed(4)};object-fit:cover"` : ""}>`;
    return full ? img : `<figure class="foto">${img}${i.pie ? `<figcaption>${this.inline(i.pie)}</figcaption>` : ""}</figure>`;
  }

  private list(items: string[]): string {
    return items.length ? `<ul>${items.map((x) => `<li>${this.inline(x)}</li>`).join("")}</ul>` : "";
  }

  private body(s: SlideIR): string {
    const t = DOC_TEXT[this.lang];
    if (s.cita) return `<blockquote><p>«${this.inline(s.cita.texto)}»</p>${s.cita.autor ? `<footer>— ${this.inline(s.cita.autor)}</footer>` : ""}</blockquote>`;
    if (s.diseno === "agenda") return `<ol class="agenda${s.puntos.length > 6 ? " larga" : ""}">${s.puntos.map((x) => `<li><span>${this.inline(x)}</span></li>`).join("")}</ol>`;
    if (s.cifras?.length)
      return `<ul class="cifras n${s.cifras.length > 4 ? 3 : s.cifras.length}${s.cifras.length === 1 ? " sola" : ""}">${s.cifras
        .map((x, i) => {
          const color = x.color ?? this.theme.series[i % this.theme.series.length];
          const paper = mix(color, this.theme.paper, 0.9);
          return `<li style="--c:#${color};--f:#${paper};--t:#${readable(color, paper)}"><strong>${this.inline(x.valor.replace(/(\d) (?=[%$A-Za-z°])/g, "$1\u00a0"))}</strong><span>${this.inline(x.texto)}</span>${x.nota ? `<small>${this.inline(x.nota)}</small>` : ""}</li>`;
        })
        .join("")}</ul>`;
    if (s.columnas?.length) {
      const cards = s.diseno === "comparacion";
      return `<div class="columnas n${s.columnas.length}${cards ? " fichas" : ""}">${s.columnas
        .map((x, i) => {
          const color = x.color ?? this.theme.series[i % this.theme.series.length];
          return `<section${cards ? ` style="--c:#${color};--t:#${inkOn(color)};--f:#${mix(color, this.theme.paper, 0.9)}"` : ""}>${x.titulo ? `<h3>${this.inline(x.titulo)}</h3>` : ""}${x.texto ? `<p>${this.inline(x.texto)}</p>` : ""}${this.list(x.puntos ?? [])}</section>`;
        })
        .join("")}</div>`;
    }
    const source = s.tabla?.fuente ?? s.grafica?.fuente ?? s.diagrama?.fuente;
    const visual = s.tabla ? this.table(s.tabla) : s.grafica ? this.chart(s.grafica, s.puntos.length > 0) : s.diagrama ? this.diagram(s.diagrama) : s.imagen ? this.image(s.imagen) : "";
    const box = visual ? `<div class="visual">${visual}${source ? `<p class="fuente">${t.source}: ${this.inline(source)}</p>` : ""}</div>` : "";
    const points = this.list(s.puntos);
    if (box && points) return `<div class="mitades${s.imagen?.alinear === "izquierda" ? " volteada" : ""}">${points}${box}</div>`;
    return box || (points && points.replace("<ul>", `<ul class="${s.puntos.length <= 3 ? "pocos" : "puntos"}">`));
  }

  slide(s: SlideIR, i: number, total: number): string {
    const id = `t${++this.ids}`;
    const w = WORDS[this.lang];
    const title = `<h${i ? 2 : 1} id="${id}">${this.inline(s.titulo)}</h${i ? 2 : 1}>`;
    const sub = s.subtitulo ? `<p class="sub">${this.inline(s.subtitulo)}</p>` : "";
    const notes = s.notas ? `<div class="orador" hidden>${esc(plain(s.notas))}</div>` : "";
    const open = (kind: string) => `<section class="lamina l-${kind}" aria-roledescription="${this.lang === "es" ? "diapositiva" : "slide"}" aria-label="${w.lamina.replace("{n}", String(i + 1)).replace("{t}", String(total))}" data-titulo="${esc(plain(s.titulo))}">`;
    const foot = `<p class="pie" aria-hidden="true"><span>${esc(plain(this.doc.titulo))}</span><span>${i + 1}</span></p>`;
    if (s.diseno === "portada" || s.diseno === "seccion" || s.diseno === "cierre") {
      const picture = s.imagen ? `<div class="costado">${this.image(s.imagen, true)}</div>` : "";
      const by = s.diseno === "portada" && this.doc.autoria ? `<p class="autor">${DOC_TEXT[this.lang].by} ${esc(this.doc.autor)}<br><span>${formatValue(this.doc.fecha, "fecha", 0, this.lang)}</span></p>` : "";
      const extra = s.puntos.length ? `<div class="contacto">${s.puntos.map((x) => `<p>${this.inline(x)}</p>`).join("")}</div>` : "";
      return `${open(`afiche l-${s.diseno}${picture ? " con-foto" : ""}`)}<div class="dentro"><span class="raya" aria-hidden="true"></span>${title}${sub}${extra}${by}</div>${picture}${notes}</section>`;
    }
    if (s.diseno === "imagen" && s.imagen) return `${open("llena")}<div class="fondo">${this.image(s.imagen, true)}</div><div class="franja">${title}${sub}</div>${notes}</section>`;
    const end = s.conclusion ? `<p class="conclusion">${this.inline(s.conclusion)}</p>` : "";
    // En una cita manda la frase: el título queda para el lector de pantalla y la vista del orador.
    const head = s.cita && s.diseno === "cita" ? title.replace("<h2", '<h2 class="solo-lector"').replace("<h1", '<h1 class="solo-lector"') : title;
    return `${open(s.cita ? "cita" : "normal")}<header>${head}${s.cita && s.diseno === "cita" ? "" : sub}</header><div class="cuerpo">${this.body(s)}${end}</div>${foot}${notes}</section>`;
  }

  css(): string {
    const t = this.theme;
    const c = (x: string) => `#${x}`;
    const soft = mix(t.headInk, t.head, 0.2);
    const mark = t.series.find((x) => contrast(x, t.head) >= 1.8) ?? soft;
    const focus = contrast(t.accent, t.paper) >= 3 ? t.accent : t.ink;
    return `
:root{--papel:${c(t.paper)};--tinta:${c(t.ink)};--suave:${c(readable(t.muted, t.paper))};--titulo:${c(t.title)};--acento:${c(t.accent)};--cabeza:${c(t.head)};--sobre:${c(t.headInk)};--sobre2:${c(readable(soft, t.head))};--marca:${c(mark)};--linea:${c(t.lineSoft)};--cebra:${c(t.zebra)};--caja:${c(t.callout)};--foco:${c(focus)};--barra:2.75rem}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%;background:var(--papel);color:var(--tinta);font-family:"${t.font}",Calibri,"Segoe UI",system-ui,-apple-system,Roboto,Arial,sans-serif}
body{margin:0;overflow-wrap:break-word}
[hidden]{display:none!important}
h1,h2,h3,p,ul,ol,figure,blockquote{margin:0;padding:0}
a{color:var(--acento)}
:focus-visible{outline:3px solid var(--foco);outline-offset:3px;border-radius:2px}
.solo-lector{position:absolute!important;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
/* ---- la lámina: su letra sale del tamaño de la pantalla y de cuánto lleva (--k) */
.lamina{--base:clamp(1.05rem,min(2.15vw,3.8vh),4.5rem);font-size:calc(var(--base)*var(--k,1));line-height:1.35;position:relative;display:flex;flex-direction:column;gap:1em;min-height:100vh;padding:1.9em 2.2em 1.5em;background:var(--papel);color:var(--tinta)}
.pasa,.pasa body{height:100%;overflow:hidden}
.pasa body{display:flex;flex-direction:column;height:100vh;height:100dvh}
.pasa main{flex:1;min-height:0;display:grid}
.pasa .lamina{min-height:0;height:100%;overflow:hidden auto;grid-area:1/1;scrollbar-width:thin}
.pasa .sigue{background-image:linear-gradient(transparent,transparent)}
.lamina h1,.lamina h2{color:var(--titulo);line-height:1.12;font-size:1.5em;font-weight:700;text-wrap:balance}
.sub{color:var(--suave);margin-top:.35em;font-size:.82em}
.cuerpo{flex:1 0 auto;display:flex;flex-direction:column;gap:.8em}
.cuerpo>*{min-width:0}
.lamina ul{list-style:none;display:grid;gap:.6em;align-content:start}
.cuerpo li{position:relative}
.cuerpo ul:not(.cifras)>li{padding-left:1.1em}
.cuerpo ul:not(.cifras)>li::before{content:"";position:absolute;left:.15em;top:.53em;width:.32em;height:.32em;border-radius:50%;background:var(--acento)}
.pocos{font-size:1.18em}
.cuerpo>ul.pocos,.cuerpo>ul.puntos{gap:.85em}
.pie{display:flex;justify-content:space-between;gap:1em;font-size:max(.42em,.75rem);color:var(--suave)}
.fuente{font-size:max(.46em,.8rem);color:var(--suave);font-style:italic}
.conclusion{border-left:.28em solid var(--acento);background:var(--caja);padding:.55em .9em;font-weight:700;font-size:max(.88em,1rem)}
.mitades{flex:1 0 auto;display:grid;grid-template-columns:minmax(0,4fr) minmax(0,6fr);gap:1.6em}
.volteada{grid-template-columns:minmax(0,6fr) minmax(0,4fr)}.volteada>ul{order:2}
.visual{flex:1 0 auto;min-width:0;display:flex;flex-direction:column;gap:.4em}
.figura{flex:1 0 11.5em;position:relative}
.figura>div{position:absolute;inset:0;display:flex;align-items:center;justify-content:center}
.figura svg{width:100%;height:100%;display:block;font-family:inherit}
.figura .corre{overflow:auto;justify-content:safe center;align-items:safe center}
.figura .corre svg{height:auto;flex:none;max-width:none}
.v-baja,.v-angosta{display:none!important}
.foto{flex:1 0 11em;height:0;display:flex;flex-direction:column;align-items:center;gap:.3em}
.foto img{flex:1;min-height:0;max-width:100%;width:auto;object-fit:contain}
.foto figcaption{font-size:max(.5em,.8rem);color:var(--suave);font-style:italic;text-align:center}
.redonda{border-radius:50%}
/* ---- tablas */
.tabla{min-width:0;overflow-x:auto}
table{border-collapse:collapse;width:100%;font-size:.78em;line-height:1.25}
th{background:var(--cabeza);color:var(--sobre);text-align:left}
th,td{padding:.5em .7em;border-bottom:1px solid var(--linea);vertical-align:middle;overflow-wrap:break-word}
tbody tr:nth-child(even){background:var(--cebra)}
.total td{font-weight:700;border-top:2px solid var(--tinta)}
.c{text-align:center}.d{text-align:right;font-variant-numeric:tabular-nums}
/* ---- diseños */
.l-afiche{background:var(--cabeza);color:var(--sobre);justify-content:center;padding:2em 3em}
.l-afiche h1,.l-afiche h2{color:inherit;font-size:2.15em}
.l-seccion h2,.l-cierre h2{font-size:1.85em}
.l-afiche .sub{color:var(--sobre2);font-size:1.05em}
.l-afiche a{color:inherit}
.raya{display:block;width:3em;height:.28em;background:var(--marca);margin-bottom:.9em}
.dentro{max-width:38em;margin-block:auto}
.contacto{font-size:max(1em,1rem);margin-top:1.2em;display:grid;gap:.3em}
.autor{margin-top:2.4em;font-size:max(.75em,1rem)}.autor span{color:var(--sobre2)}
.con-foto{display:grid;grid-template-columns:minmax(0,1fr) 42%;align-items:center;padding-right:0}
.costado{position:absolute;inset:0 0 0 auto;width:40%}
.costado img,.fondo img{width:100%;height:100%;object-fit:cover;display:block}
.pista{display:none;font-size:max(.5em,.8rem);color:var(--suave);text-align:center}
.pista.v-amplia{display:block}.pista.v-amplia,.pista.v-baja{position:absolute;right:0;bottom:0;z-index:1;background:var(--papel);border:1px solid var(--linea);border-radius:1em;padding:.1em .7em}
.ramas,.ramas ul{display:grid;gap:.45em}.ramas ul{margin-top:.45em;padding-left:.9em;border-left:2px solid var(--linea)}.ramas>li>span{font-weight:700;color:var(--titulo)}.ramas>li>ul>li>span{font-weight:700}
.agenda{font-size:1.1em;counter-reset:n;list-style:none;display:grid;gap:.75em}
.agenda.larga{grid-template-columns:1fr 1fr;column-gap:2em}
.agenda li{counter-increment:n;display:grid;grid-template-columns:2em 1fr;align-items:baseline}
.agenda li::before{content:counter(n);color:var(--acento);font-weight:700;font-size:1.2em}
.cifras{display:grid!important;gap:.9em!important;margin-block:auto;grid-template-columns:repeat(var(--n,3),minmax(0,1fr))}
.cifras.n1{--n:1}.cifras.n2{--n:2}.cifras.n3{--n:3}.cifras.n4{--n:4}
.cifras li{background:var(--f);border-left:.28em solid var(--c);padding:.8em .9em;display:flex;flex-direction:column;gap:.25em}
.cifras strong{font-size:2.1em;line-height:1.05;color:var(--t)}
.cifras small{font-size:.75em;color:var(--suave)}
.sola li{background:none;border:0;padding:0}.sola strong{font-size:4.6em}.sola span{font-size:1.2em}
.columnas{flex:1 0 auto;display:grid;gap:1.6em;grid-template-columns:repeat(2,minmax(0,1fr));align-items:start}
.columnas.n3{grid-template-columns:repeat(3,minmax(0,1fr))}
.columnas section{display:grid;gap:.6em}
.columnas h3{font-size:1.02em;color:var(--acento)}
.columnas.fichas{align-items:stretch;flex:none;gap:1em}
.columnas.fichas section{background:var(--f);padding-bottom:.9em;align-content:start}
.columnas.fichas h3{background:var(--c);color:var(--t);padding:.4em .7em}
.columnas.fichas section>:not(h3){margin-inline:.7em}
.l-cita .cuerpo{justify-content:center}
blockquote{border-left:.28em solid var(--acento);padding:.2em 0 .2em 1.1em;max-width:34em;margin-inline:auto}
blockquote p{font-size:1.45em;font-style:italic;line-height:1.25;color:var(--titulo);text-wrap:pretty}
blockquote footer{margin-top:.7em;color:var(--suave)}
.lamina.l-llena{padding:0;gap:0}
.fondo{position:absolute;inset:0}
.franja{position:relative;margin-top:auto;background:var(--cabeza);padding:.9em 2.2em}
.franja h2{color:var(--sobre)}.franja .sub{color:var(--sobre2)}
/* ---- controles */
.barra{display:flex;align-items:center;gap:.25rem;min-height:var(--barra);padding:0 max(.5rem,env(safe-area-inset-right)) env(safe-area-inset-bottom) max(.5rem,env(safe-area-inset-left));background:#16181d;color:#f4f5f7;font-size:.95rem}
.barra button{display:grid;place-items:center;min-width:2.75rem;height:2.75rem;border:0;border-radius:.4rem;background:none;color:inherit;font:inherit;cursor:pointer}
.barra button:hover{background:#2b2f37}.barra button:disabled{opacity:.35;cursor:default}
.barra :focus-visible,.notas:focus-visible{outline-color:#fff;outline-offset:-3px}
.barra svg{width:1.3rem;height:1.3rem;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.cuenta{min-width:4.5em;text-align:center;font-variant-numeric:tabular-nums}
.aire{flex:1}
.notas{background:#16181d;color:#f4f5f7;padding:.8rem 1rem;max-height:34vh;overflow:auto;font-size:1.05rem;line-height:1.5;border-bottom:1px solid #3a3f49}
.notas p+p{margin-top:.5em}
.llena .barra{position:fixed;inset:auto 0 0;transition:transform .2s}.quieta .barra{transform:translateY(105%)}.quieta{cursor:none}
/* ---- pantalla de pie o angosta: una columna */
@media (max-width:47.99em) and (max-aspect-ratio:13/10),(max-aspect-ratio:1/1){
.lamina{--base:clamp(1.05rem,min(4.7vw,2.9vh),2rem);padding:1.5em 1.2em 1.1em;gap:.95em}
.lamina h1,.lamina h2{font-size:1.45em}
.l-afiche{padding:2em 1.4em}.l-afiche h1,.l-afiche h2{font-size:1.85em}
.mitades,.volteada,.columnas,.columnas.n3,.agenda.larga{grid-template-columns:minmax(0,1fr);flex:none}
.volteada>ul{order:0}.columnas{gap:1.1em}.visual{flex:none}
.cifras{margin-block:0}.cifras.n3,.cifras.n4{--n:2}.sola strong{font-size:3.4em}.sola{margin-block:auto}
.figura{flex:none;aspect-ratio:21/10}.figura:has(>.v-amplia.corre){aspect-ratio:auto;height:62vh}
.foto{flex:none;height:auto}.foto img{width:100%;height:auto;flex:none}
.con-foto{display:flex;padding:0 0 1.4em}.con-foto .dentro{padding:0 1.4em;margin-block:0 auto}.costado{position:static;order:-1;width:100%;height:38vh;flex:none}
.franja{padding:.9em 1.2em}
}
/* ---- celular: además, cada figura con su dibujo y las tablas anchas como fichas */
@media (max-width:47.99em) and (max-aspect-ratio:13/10){
.cifras{--n:1!important}.cifras strong{font-size:1.9em}
.v-amplia{display:none!important}.v-angosta{display:block!important}
.figura{min-height:0;aspect-ratio:auto}.figura>div{position:static}.figura svg{height:auto;max-height:none}
.figura .corre{overflow:auto}
table{font-size:.92em}
.fichas thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
table.fichas,.fichas tbody,.fichas tr,.fichas td{display:block}
.fichas tr{border:1px solid var(--linea);border-left:.25em solid var(--acento);padding:.35em .8em;margin-bottom:.7em;background:var(--papel)!important}
.fichas tr.total{background:var(--caja)!important}
.fichas td{display:flex;justify-content:space-between;gap:1em;text-align:right;padding:.4em 0;border:0;border-bottom:1px solid var(--linea)}
.fichas td:last-child{border-bottom:0}.fichas .total td{border-top:0}
.fichas td::before{content:attr(data-t);color:var(--suave);font-weight:400;text-align:left;flex:none;max-width:48%}
}
/* ---- celular acostado: ancho pero bajo */
@media (max-height:31em) and (min-aspect-ratio:13/10){
:root{--barra:2.25rem}.barra button{height:2.25rem}
.lamina{--base:clamp(1rem,4.3vh,1.3rem);padding:1em 1.5em .7em;gap:.6em}
.lamina h1,.lamina h2{font-size:1.25em}.l-afiche h1,.l-afiche h2{font-size:1.7em}
.l-afiche{padding:1em 2em}.autor{margin-top:1.2em}.raya{margin-bottom:.6em}
.v-amplia{display:none!important}.v-baja{display:flex!important}
.figura{flex-basis:9.5em}.foto{flex-basis:8em}.pie{display:none}.cifras strong{font-size:1.7em}.sola strong{font-size:3em}
table{font-size:.88em}blockquote p{font-size:1.25em}
}
@media (prefers-reduced-motion:no-preference){.pasa .lamina{animation:entra .22s ease-out}@keyframes entra{from{opacity:0}}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important;scroll-behavior:auto!important}}
@media (forced-colors:active){.cifras li,.conclusion,blockquote{border-color:CanvasText}.barra button{border:1px solid ButtonText}}
/* ---- impresión: una lámina por página, con sus medidas de proyector */
@page{size:1280px 720px;margin:0}
.imprime .lamina{--base:27px!important;width:1280px;height:720px!important}
@media print{
html,body,.pasa,.pasa body{height:auto!important;overflow:visible!important;display:block!important;background:none}
.pasa main{display:block}.barra,.notas,.anuncio{display:none!important}
.lamina{--base:27px!important;width:1280px!important;height:720px!important;min-height:0!important;overflow:hidden!important;break-after:page;break-inside:avoid;animation:none!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.lamina:last-of-type{break-after:auto}
}`.trim();
  }

  html(): Buffer {
    const w = WORDS[this.lang];
    const { doc } = this;
    const css = this.css();
    const icon = (d: string) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
    const button = (does: string, label: string, d: string, more = "") => `<button type="button" data-hace="${does}" aria-label="${label}" title="${label}"${more}>${icon(d)}</button>`;
    // Nada entra ni sale: sin red, sin marcos, sin formularios; solo este estilo, este guion y las imágenes que van adentro.
    const policy = `default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src ${hashOf(DECK_JS)}; base-uri 'none'; form-action 'none'`;
    const data = (["lamina", "orador", "luego", "sin"] as const).map((k) => ` data-${k}="${esc(w[k])}"`).join("");
    const total = doc.diapositivas.length;
    return Buffer.from(
      `<!doctype html>\n<html lang="${this.lang}"${data}>\n<head>\n<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${policy}">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n<meta name="author" content="${esc(doc.autor)}">\n<meta name="laminas" content="${total}">\n<title>${esc(plain(doc.titulo))}</title>\n<style>${css}</style>\n</head>\n<body>\n<main aria-label="${esc(`${plain(doc.titulo)}, ${w.que}`)}">\n${doc.diapositivas.map((s, i) => this.slide(s, i, total)).join("\n")}\n</main>\n` +
        `<div class="notas" role="region" aria-label="${w.notas}" tabindex="0" hidden><div></div></div>\n<nav class="barra" aria-label="${w.controles}" hidden>${button("antes", w.antes, "M15 5l-7 7 7 7")}<span class="cuenta" aria-hidden="true"></span>${button("sigue", w.sigue, "M9 5l7 7-7 7")}<span class="aire"></span>${button("notas", w.notas, "M5 4h14v12l-4 4H5zM8.500 9h7M8.500 13h5", ' aria-expanded="false"')}${button("orador", w.orador, "M4 5h16v10H4zM12 15v4M8 19h8")}${button("imprime", w.imprime, "M7 8V4h10v4M7 17H4v-7h16v7h-3M7 14h10v6H7z")}${button("pantalla", w.pantalla, "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5")}</nav>\n<p class="anuncio solo-lector" role="status" aria-live="polite"></p>\n<script>${DECK_JS}</script>\n</body>\n</html>\n`,
      "utf8",
    );
  }
}

export const buildHtmlDeck = (doc: DocIR, assets: Assets = new Map()): Buffer => new Deck(doc, assets).html();
