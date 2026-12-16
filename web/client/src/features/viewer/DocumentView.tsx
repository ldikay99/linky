import { Fragment, useMemo, useState, type CSSProperties } from "react";
import { DOC_TEXT, chartAlt, formatValue, parseInline, type BlockIR, type ChartIR, type DocIR, type Lang, type SlideIR, type TableIR, type Theme } from "../../../../shared/documents";
import { chartScene, chartSize } from "../../../../shared/chartScene";
import { ExtraBlock } from "../documents/ExtraBlocks";
import "../../styles/documents.css";

/** **Negrita** y *cursiva* de un texto. */
function Inline({ text }: { text: string }) {
  return (
    <>
      {parseInline(text).map((r, i) => (r.l ? (
          <a key={i} href={r.l} target="_blank" rel="noopener noreferrer">
            {r.t}
          </a>
        ) : r.b ? <strong key={i}>{r.t}</strong> : r.i ? <em key={i}>{r.t}</em> : <Fragment key={i}>{r.t}</Fragment>))}
    </>
  );
}

const ALIGN = { izquierda: "is-left", centro: "is-center", derecha: "is-right" } as const;

function DataTable({ t, lang, cell }: { t: TableIR; lang: Lang; cell?: (r: number, c: number) => string }) {
  return (
    <div className="dv-table">
      <table>
        <thead>
          <tr>
            {t.columnas.map((c, j) => (
              <th key={j} scope="col" className={ALIGN[c.alinear]}>
                {c.titulo}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {t.filas.map((r, i) => (
            <tr key={i} className={t.totales && i === t.filas.length - 1 ? "is-total" : undefined}>
              {t.columnas.map((c, j) => (
                <td key={j} className={ALIGN[c.alinear]}>
                  {cell ? cell(i, j) : formatValue(r[j] ?? null, c.formato, c.decimales, lang)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Los colores y la letra del documento, para que la hoja los use. */
const themeVars = (t: Theme) =>
  ({
    "--dv-head": `#${t.head}`,
    "--dv-head-ink": `#${t.headInk}`,
    "--dv-title": `#${t.title}`,
    "--dv-accent": `#${t.accent}`,
    "--dv-zebra": `#${t.zebra}`,
    "--dv-callout": `#${t.callout}`,
    "--dv-font": `"${t.font}", Calibri, Carlito, "Segoe UI", Arial, sans-serif`,
  }) as CSSProperties;

/** Ancho del texto de una página Carta en puntos: con él, la gráfica sale del mismo tamaño que en el archivo. */
const TEXT_W = 468;

/** La gráfica como SVG (la misma geometría del PDF), con su texto alternativo y sus datos en una tabla. */
function ChartView({ chart, lang, compact = false, room = TEXT_W }: { chart: ChartIR; lang: Lang; compact?: boolean; room?: number }) {
  const { w, h } = useMemo(() => (compact ? { w: 720, h: 400 } : chartSize(chart, room)), [chart, compact, room]);
  const scene = useMemo(() => chartScene(chart, w, h, lang), [chart, w, h, lang]);
  const data = useMemo(() => (compact ? null : dataOf(chart)), [chart, compact]);
  const t = DOC_TEXT[lang];
  const size = compact ? undefined : { width: `${Math.round((w / room) * 1000) / 10}%` };
  return (
    <figure className={`dv-chart ${chart.alinear ? ALIGN[chart.alinear] : ""}`}>
      {chart.titulo && !compact && <figcaption>{chart.titulo}</figcaption>}
      <svg viewBox={`0 0 ${scene.width} ${scene.height}`} role="img" aria-label={chartAlt(chart, lang)} style={size}>
        {scene.items.map((p, i) => {
          if (p.k === "rect") return <rect key={i} x={p.x} y={p.y} width={p.w} height={p.h} fill={p.fill} fillOpacity={p.opacity} />;
          if (p.k === "line") return <line key={i} x1={p.x1} y1={p.y1} x2={p.x2} y2={p.y2} stroke={p.stroke} strokeWidth={p.w} />;
          if (p.k === "circle") return <circle key={i} cx={p.cx} cy={p.cy} r={p.r} fill={p.fill} stroke={p.stroke} strokeWidth={p.w} />;
          if (p.k === "path") return <path key={i} d={p.d} fill={p.fill ?? "none"} fillOpacity={p.opacity} stroke={p.stroke} strokeWidth={p.w} strokeLinejoin="round" />;
          return (
            <text key={i} x={p.x} y={p.y} fontSize={p.size} textAnchor={p.anchor} fill={p.fill} fontWeight={p.bold ? 700 : undefined}>
              {p.text}
            </text>
          );
        })}
      </svg>
      {data && (
        <details className="dv-data">
          <summary>Ver datos</summary>
          <DataTable t={data} lang={lang} />
        </details>
      )}
      {chart.fuente && !compact && (
        <p className="dv-source">
          {t.source}: {chart.fuente}
        </p>
      )}
    </figure>
  );
}

/** Los datos de una gráfica como tabla. */
function dataOf(c: ChartIR): TableIR {
  const fmt = (eje2?: boolean) => (eje2 && c.formato2 ? c.formato2 : { formato: c.formato === "texto" ? ("decimal" as const) : c.formato, decimales: c.decimales });
  const text = (titulo: string) => ({ titulo, formato: "texto" as const, decimales: 0, alinear: "izquierda" as const });
  const num = (titulo: string, eje2?: boolean) => ({ titulo, ...fmt(eje2), alinear: "derecha" as const });
  if (c.grafica === "dispersion") return { columnas: [text("Serie"), { ...text(c.ejeX ?? "X"), alinear: "derecha" }, num(c.ejeY ?? "Y")], filas: c.series.flatMap((s) => s.valores.map((v, i) => [s.nombre, s.x?.[i] ?? null, v])), totales: false };
  return { columnas: [text(c.ejeX ?? ""), ...c.series.map((s) => num(s.nombre, s.eje2))], filas: c.categorias.map((k, i) => [k, ...c.series.map((s) => s.valores[i] ?? null)]), totales: false };
}

function Block({ b, lang }: { b: BlockIR; lang: Lang }) {
  const t = DOC_TEXT[lang];
  switch (b.tipo) {
    case "parrafo":
      return (
        <p className={b.estilo !== "normal" ? `dv-callout dv-callout--${b.estilo}` : b.alinear ? (b.alinear === "justificado" ? "is-justified" : ALIGN[b.alinear]) : undefined}>
          <Inline text={b.texto} />
        </p>
      );
    case "subtitulo":
      return (
        <h3>
          <Inline text={b.texto} />
        </h3>
      );
    case "lista": {
      const L = b.ordenada ? "ol" : "ul";
      return (
        <L>
          {b.items.map((it, i) => (
            <li key={i}>
              <Inline text={it} />
            </li>
          ))}
        </L>
      );
    }
    case "tabla":
      return (
        <div className="dv-block">
          {b.titulo && <p className="dv-caption">{b.titulo}</p>}
          <DataTable t={b} lang={lang} />
          {b.fuente && (
            <p className="dv-source">
              {t.source}: {b.fuente}
            </p>
          )}
        </div>
      );
    case "grafica":
      return <ChartView chart={b} lang={lang} />;
    case "salto":
      return <hr className="dv-break" />;
    default:
      return <ExtraBlock b={b} lang={lang} />;
  }
}

function Pages({ doc }: { doc: DocIR }) {
  const t = DOC_TEXT[doc.idioma];
  return (
    <article className={`dv-page ${doc.orientacion === "horizontal" ? "dv-page--wide" : ""}`} lang={doc.idioma} style={themeVars(doc.tema)}>
      {doc.portada ? (
        <header className="dv-cover">
          <h1>{doc.titulo}</h1>
          {doc.subtitulo && <p className="dv-sub">{doc.subtitulo}</p>}
          {doc.portada.detalle.map((d, i) => (
            <p key={i} className="dv-detail">
              {d}
            </p>
          ))}
          {doc.autoria && (
            <p className="dv-by">
              {t.by} {doc.autor}
              <br />
              <span>{formatValue(doc.fecha, "fecha", 0, doc.idioma)}</span>
            </p>
          )}
        </header>
      ) : (
        <header className="dv-head">
          <h1>{doc.titulo}</h1>
          {doc.subtitulo && <p className="dv-sub">{doc.subtitulo}</p>}
          {doc.autoria && (
            <p className="dv-by">
              {t.by} {doc.autor} · {formatValue(doc.fecha, "fecha", 0, doc.idioma)}
            </p>
          )}
        </header>
      )}
      {doc.secciones.map((s, i) => (
        <section key={i}>
          {s.titulo && <h2>{s.titulo}</h2>}
          {s.bloques.map((b, j) => (
            <Block key={j} b={b} lang={doc.idioma} />
          ))}
        </section>
      ))}
    </article>
  );
}

function Workbook({ doc }: { doc: DocIR }) {
  const [at, setAt] = useState(0);
  const sheet = doc.hojas[at] ?? doc.hojas[0];
  const cell = (r: number, c: number) => {
    const v = sheet.filas[r]?.[c] ?? null;
    return formatValue(v !== null && typeof v === "object" ? v.v : v, sheet.columnas[c].formato, sheet.columnas[c].decimales, doc.idioma);
  };
  const table: TableIR = { columnas: sheet.columnas, filas: sheet.filas.map((r) => r.map((v) => (v !== null && typeof v === "object" ? v.v : v))), totales: sheet.totales };
  return (
    <div className="dv dv--sheet" style={themeVars(doc.tema)}>
      <div className="dv-sheet">
        {table.columnas.length > 0 && <DataTable t={table} lang={doc.idioma} cell={cell} />}
        {sheet.graficas.map((g, i) => (
          <ChartView key={i} chart={{ ancho: 15.5, alto: 9.5, ...g }} lang={doc.idioma} room={560} />
        ))}
      </div>
      {doc.hojas.length > 1 && (
        <div className="v-sheet__tabs" role="tablist" aria-label={DOC_TEXT[doc.idioma].sheet}>
          {doc.hojas.map((s, i) => (
            <button key={s.nombre} type="button" role="tab" aria-selected={i === at} className={i === at ? "is-on" : ""} onClick={() => setAt(i)}>
              {s.nombre}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Slide({ s, i, doc }: { s: SlideIR; i: number; doc: DocIR }) {
  const lang = doc.idioma;
  const t = DOC_TEXT[lang];
  const dark = s.diseno !== "contenido";
  const visual = s.tabla || s.grafica;
  return (
    <section className={`dv-slide ${dark ? `dv-slide--dark dv-slide--${s.diseno}` : ""}`} aria-label={`${t.slide} ${i + 1}: ${s.titulo}`}>
      <div className="dv-slide__body">
        <h2>{s.titulo}</h2>
        {s.subtitulo && <p className="dv-slide__sub">{s.subtitulo}</p>}
        {s.diseno === "portada" && doc.autoria && (
          <p className="dv-slide__by">
            {t.by} {doc.autor}
            <br />
            <span>{formatValue(doc.fecha, "fecha", 0, lang)}</span>
          </p>
        )}
        {!dark && (
          <div className={`dv-slide__cols ${s.puntos.length && visual ? "has-both" : ""}`}>
            {s.puntos.length > 0 && (
              <ul>
                {s.puntos.map((p, k) => (
                  <li key={k}>
                    <Inline text={p} />
                  </li>
                ))}
              </ul>
            )}
            {s.tabla && <DataTable t={s.tabla} lang={lang} />}
            {s.grafica && <ChartView chart={s.grafica} lang={lang} compact />}
          </div>
        )}
      </div>
      {!dark && (
        <footer>
          <span>{doc.titulo}</span>
          <span>{i + 1}</span>
        </footer>
      )}
    </section>
  );
}

function Deck({ doc }: { doc: DocIR }) {
  return (
    <div className="dv dv--deck" style={themeVars(doc.tema)}>
      {doc.diapositivas.map((s, i) => (
        <Slide key={i} s={s} i={i} doc={doc} />
      ))}
    </div>
  );
}

/** Vista previa de un documento armado por Linky: Word, PDF y Markdown como páginas, Excel como hojas, PowerPoint como diapositivas. */
export function DocumentView({ doc }: { doc: DocIR }) {
  if (doc.formato === "xlsx" || doc.formato === "csv") return <Workbook doc={doc} />;
  if (doc.formato === "pptx") return <Deck doc={doc} />;
  return (
    <div className="dv">
      <Pages doc={doc} />
    </div>
  );
}
