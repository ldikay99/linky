/** Bloques que no son texto, tabla ni gráfica en la vista de un documento: diagramas, imágenes y firmas. */
import { useMemo, type CSSProperties } from "react";
import { chartScene, type Scene } from "../../../../shared/chartScene";
import { diagramAlt, fitDiagram, type DiagramIR } from "../../../../shared/diagram/index";
import { diagramScene } from "../../../../shared/diagram/scene";
import { DOC_TEXT, formatValue, imageBox, plain, type BlockIR, type DocIR, type ImageIR, type Lang, type SlideIR } from "../../../../shared/documents";
import { wrapText } from "../../../../shared/metrics";
import { CHART_SCALE, SLIDE, layoutSlide, type SlideEl } from "../../../../shared/slides";
import { api } from "../../api";
import "../../styles/figures.css";

function Prims({ items }: { items: Scene["items"] }) {
  return (
    <>
      {items.map((p, i) => {
        if (p.k === "rect") return <rect key={i} x={p.x} y={p.y} width={p.w} height={p.h} fill={p.fill} fillOpacity={p.opacity} />;
        if (p.k === "line") return <line key={i} x1={p.x1} y1={p.y1} x2={p.x2} y2={p.y2} stroke={p.stroke} strokeWidth={p.w} />;
        if (p.k === "circle") return <circle key={i} cx={p.cx} cy={p.cy} r={p.r} fill={p.fill} stroke={p.stroke} strokeWidth={p.w} />;
        if (p.k === "path") return <path key={i} d={p.d} fill={p.fill ?? "none"} fillOpacity={p.opacity} stroke={p.stroke} strokeWidth={p.w} strokeLinejoin="round" strokeDasharray={p.dash?.join(" ")} />;
        return (
          <text key={i} x={p.x} y={p.y} fontSize={p.size} textAnchor={p.anchor} fill={p.fill} fontWeight={p.bold ? 700 : undefined}>
            {p.text}
          </text>
        );
      })}
    </>
  );
}

/** Una escena (gráfica o diagrama) como SVG. */
export function SceneSvg({ scene, label, style }: { scene: Scene; label: string; style?: CSSProperties }) {
  return (
    <svg viewBox={`0 0 ${scene.width} ${scene.height}`} role="img" aria-label={label} style={style}>
      <Prims items={scene.items} />
    </svg>
  );
}

/** Ancho del texto de una página Carta en puntos: el dibujo sale del mismo tamaño que en el archivo. */
const ROOM = { w: 468, h: 560 };
const percent = (w: number) => `${Math.round((w / ROOM.w) * 1000) / 10}%`;

export function DiagramFigure({ d, lang, room = ROOM }: { d: DiagramIR; lang: Lang; room?: { w: number; h: number } }) {
  const { laid, w } = useMemo(() => fitDiagram(d, room, { lang }), [d, room, lang]);
  const scene = useMemo(() => diagramScene(laid), [laid]);
  return (
    <figure className={`dx-figure ${d.alinear ? `dx-${d.alinear}` : ""}`}>
      {d.titulo && <figcaption>{d.titulo}</figcaption>}
      <SceneSvg scene={scene} label={diagramAlt(d, lang)} style={{ width: `${Math.round((w / room.w) * 1000) / 10}%` }} />
      {d.fuente && (
        <p className="dv-source">
          {DOC_TEXT[lang].source}: {d.fuente}
        </p>
      )}
    </figure>
  );
}

export function ImageFigure({ i }: { i: ImageIR }) {
  const box = imageBox(i, ROOM.w, ROOM.h);
  const side = i.alrededor ? (i.alinear === "izquierda" ? "dx-left" : "dx-right") : `dx-${i.alinear ?? "centro"}`;
  return (
    <figure className={`dx-image ${side}`} style={{ width: percent(box.w) }}>
      <img src={api.fileUrl(i.archivo)} alt={i.alt ?? i.pie ?? ""} className={i.recorte === "circulo" ? "is-round" : undefined} style={{ aspectRatio: `${box.w} / ${box.h}` }} />
      {i.pie && <p className="dv-source">{i.pie}</p>}
    </figure>
  );
}

export function ExtraBlock({ b, lang }: { b: BlockIR; lang: Lang }) {
  if (b.tipo === "diagrama") return <DiagramFigure d={b} lang={lang} />;
  if (b.tipo === "imagen") return <ImageFigure i={b} />;
  if (b.tipo !== "firmas") return null;
  return (
    <div className="dx-signs">
      {b.firmantes.map((s, i) => (
        <div key={i}>
          <div className="dx-signs__line">{s.firma && <img src={api.fileUrl(s.firma)} alt={s.nombre ? `Firma de ${s.nombre}` : "Firma"} />}</div>
          {s.nombre && <strong>{s.nombre}</strong>}
          {s.cargo && <span>{s.cargo}</span>}
          {s.fecha && <span>{s.fecha}</span>}
        </div>
      ))}
    </div>
  );
}

/** Una lámina completa con la misma geometría que el archivo: lo que se ve es lo que se descarga. */
export function SlideFigure({ s, i, doc }: { s: SlideIR; i: number; doc: DocIR }) {
  const laid = useMemo(() => layoutSlide(s, doc, i), [s, i, doc]);
  const lang = doc.idioma;
  const label = `${DOC_TEXT[lang].slide} ${i + 1}: ${s.titulo}`;
  return (
    <section className="dx-slide" aria-label={label}>
      <h2 className="sr-only">{s.titulo}</h2>
      <svg viewBox={`0 0 ${SLIDE.w} ${SLIDE.h}`} role="img" aria-label={label}>
        <rect width={SLIDE.w} height={SLIDE.h} fill={`#${laid.bg}`} />
        {laid.els.map((el, k) => (
          <SlideElement key={k} el={el} doc={doc} id={`dx${i}-${k}`} />
        ))}
      </svg>
      {laid.notes && (
        <details className="dx-notes">
          <summary>Notas del orador</summary>
          <p>{laid.notes}</p>
        </details>
      )}
    </section>
  );
}

const ANCHOR = { left: "start", center: "middle", right: "end" } as const;

function SlideText({ el }: { el: Extract<SlideEl, { k: "text" }> }) {
  const rows = el.paras.map((p) => {
    const indent = p.bullet ? 20 * (p.size / 18) : 0;
    return { p, indent, lines: wrapText(p.runs.map((r) => r.t).join(""), p.size, el.w - indent, p.bold) };
  });
  const total = rows.reduce((n, r, i) => n + (i ? (r.p.gap ?? 0) : 0) + r.lines.length * r.p.size * 1.2, 0);
  let y = el.anchor === "ctr" ? el.y + (el.h - total) / 2 : el.anchor === "b" ? el.y + el.h - total : el.y;
  return (
    <>
      {rows.map(({ p, indent, lines }, i) => {
        if (i) y += p.gap ?? 0;
        const top = y;
        y += lines.length * p.size * 1.2;
        const x = p.align === "center" ? el.x + el.w / 2 : p.align === "right" ? el.x + el.w : el.x + indent;
        return (
          <text key={i} fontSize={p.size} fill={`#${p.color}`} fontWeight={p.bold ? 700 : undefined} fontStyle={p.italic ? "italic" : undefined} textAnchor={ANCHOR[p.align ?? "left"]}>
            {p.bullet && (
              <tspan x={el.x + 2} y={top + p.size * 0.95} fill={`#${p.bulletColor ?? p.color}`}>
                {p.bullet}
              </tspan>
            )}
            {lines.map((t, k) => (
              <tspan key={k} x={x} y={top + k * p.size * 1.2 + p.size * 0.95} textAnchor={ANCHOR[p.align ?? "left"]}>
                {t}
              </tspan>
            ))}
          </text>
        );
      })}
    </>
  );
}

function SlideElement({ el, doc, id }: { el: SlideEl; doc: DocIR; id: string }) {
  const lang = doc.idioma;
  if (el.k === "text") return <SlideText el={el} />;
  if (el.k === "box") return <rect x={el.x} y={el.y} width={el.w} height={el.h} fill={`#${el.fill}`} />;
  if (el.k === "image")
    return (
      <>
        {el.round && (
          <clipPath id={id}>
            <ellipse cx={el.x + el.w / 2} cy={el.y + el.h / 2} rx={el.w / 2} ry={el.h / 2} />
          </clipPath>
        )}
        <image href={api.fileUrl(el.image.archivo)} x={el.x} y={el.y} width={el.w} height={el.h} preserveAspectRatio="xMidYMid slice" clipPath={el.round ? `url(#${id})` : undefined} />
      </>
    );
  if (el.k === "chart" || el.k === "diagram") {
    const k = CHART_SCALE;
    const scene = el.k === "chart" ? chartScene(el.chart, el.w / k, el.h / k, lang) : diagramScene(fitDiagram(el.diagram, { w: el.w + 1, h: el.h + 1 }, { theme: doc.tema, lang, grow: 4 }).laid);
    return (
      <g transform={`translate(${el.x} ${el.y}) scale(${el.w / scene.width})`}>
        <Prims items={scene.items} />
      </g>
    );
  }
  const t = el.table;
  const th = doc.tema;
  const rows = [t.columnas.map((c) => c.titulo), ...t.filas.map((r) => t.columnas.map((c, j) => plain(formatValue(r[j] ?? null, c.formato, c.decimales, lang))))];
  let y = el.y;
  return (
    <>
      {rows.map((r, n) => {
        const h = el.heights[n];
        const top = y;
        y += h;
        const total = t.totales && n === rows.length - 1;
        const bold = n === 0 || total;
        let x = el.x;
        return (
          <g key={n}>
            <rect x={el.x} y={top} width={el.w} height={h} fill={`#${n === 0 ? th.head : total || n % 2 === 0 ? th.zebra : th.paper}`} />
            {r.map((v, j) => {
              const left = x;
              x += el.widths[j];
              const a = t.columnas[j].alinear;
              const lines = wrapText(v, el.size, el.widths[j] - 14, bold);
              const at = a === "derecha" ? left + el.widths[j] - 7 : a === "centro" ? left + el.widths[j] / 2 : left + 7;
              return (
                <text key={j} fontSize={el.size} fontWeight={bold ? 700 : undefined} fill={`#${n === 0 ? th.headInk : th.ink}`} textAnchor={a === "derecha" ? "end" : a === "centro" ? "middle" : "start"}>
                  {lines.map((l, k) => (
                    <tspan key={k} x={at} y={top + (h - lines.length * el.size * 1.2) / 2 + k * el.size * 1.2 + el.size * 0.95}>
                      {l}
                    </tspan>
                  ))}
                </text>
              );
            })}
          </g>
        );
      })}
    </>
  );
}
