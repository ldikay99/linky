/** Bloques que no son texto, tabla ni gráfica en la vista de un documento: diagramas, imágenes y firmas. */
import { useMemo, type CSSProperties } from "react";
import type { Scene } from "../../../../shared/chartScene";
import { diagramAlt, fitDiagram, type DiagramIR } from "../../../../shared/diagram/index";
import { diagramScene } from "../../../../shared/diagram/scene";
import { DOC_TEXT, imageBox, type BlockIR, type ImageIR, type Lang } from "../../../../shared/documents";
import { api } from "../../api";
import "../../styles/figures.css";

/** Una escena (gráfica o diagrama) como SVG. */
export function SceneSvg({ scene, label, style }: { scene: Scene; label: string; style?: CSSProperties }) {
  return (
    <svg viewBox={`0 0 ${scene.width} ${scene.height}`} role="img" aria-label={label} style={style}>
      {scene.items.map((p, i) => {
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
