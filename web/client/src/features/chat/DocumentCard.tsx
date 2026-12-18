import "../../styles/documents.css";
import "../../styles/figures.css";
import { formatLabel } from "../../../../shared/documents";
import type { Attachment, FilePart } from "../../../../shared/protocol";
import { api } from "../../api";
import { Icon, kindIcon } from "../../ui/icons";
import { Button, formatBytes } from "../../ui/primitives";
import { FileThumb, lookOf } from "./FileThumb";

/** «3 páginas», «1 hoja»: lo que de verdad ocupa el documento. */
export const pagesText = (p: { unidad: string; n: number }) => `${p.n} ${p.n === 1 ? p.unidad : `${p.unidad}s`}`;

/**
 * Un documento que Linky armó: nombre, tamaño, Ver (visor) y Descargar, con su vista previa: la imagen tal cual o la primera página,
 * lámina u hoja en miniatura viva (FileThumb). Clic en ella abre el visor. Otra versión es otra tarjeta, con lo que cambió.
 */
export function DocumentCard({ part, onOpen }: { part: FilePart; onOpen: (a: Attachment) => void }) {
  const { file, format, version, pages, changes, photo } = part;
  // Un diagrama o una gráfica como imagen se ve ahí mismo, y se descarga en el formato que sirva.
  const picture = file.kind === "image";
  // Una foto que la persona pasó a otro formato no tiene de dónde salir como SVG o PDF.
  const figure = picture && !photo;
  const facts = [formatLabel(format), ...(pages ? [pagesText(pages)] : []), formatBytes(file.size), ...(version > 1 ? [`Versión ${version}`] : [])];
  return (
    <section className="doc-card" aria-label={`Documento ${file.name}`}>
      <span className={`att__icon att__icon--${file.kind}`}>
        <Icon name={kindIcon(file.kind)} size={20} />
      </span>
      <div className="doc-card__meta">
        <p className="doc-card__name" title={file.name}>
          {file.name}
        </p>
        <p className="doc-card__sub">{facts.join(" · ")}</p>
      </div>
      <div className="doc-card__actions">
        <Button variant="secondary" size="sm" icon="eye" onClick={() => onOpen(file)}>
          Ver
        </Button>
        {figure ? (
          <div className="doc-card__formats" role="group" aria-label="Descargar como">
            {([...new Set([format, "png", "svg", "pdf"] as const)]).map((f, i) => (
              <a key={f} className="btn btn--ghost btn--sm" href={f === format ? api.fileUrl(file.id, true) : api.fileAs(file.id, f)} download aria-label={`Descargar como ${f.toUpperCase()}`}>
                {!i && <Icon name="download" size={15} />}
                <span>{f.toUpperCase()}</span>
              </a>
            ))}
          </div>
        ) : (
          <a className="btn btn--ghost btn--sm" href={api.fileUrl(file.id, true)} download>
            <Icon name="download" size={15} />
            <span>Descargar</span>
          </a>
        )}
      </div>
      {picture ? (
        <button type="button" className="doc-card__figure" onClick={() => onOpen(file)} aria-label={`Ver ${file.name} más grande`}>
          <img src={api.fileUrl(file.id)} alt={file.name} loading="lazy" />
        </button>
      ) : (
        lookOf(file) !== "icon" && (
          <button type="button" className="doc-card__preview" onClick={() => onOpen(file)} aria-label={`Abrir ${file.name}`}>
            <FileThumb att={file} size="card" />
          </button>
        )
      )}
      {changes && changes.length > 0 && (
        <ul className="doc-card__changes" aria-label="Qué cambió">
          {changes.map((c, i) => (
            <li key={i}>{c}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
