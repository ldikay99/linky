import "../../styles/documents.css";
import { FORMAT_LABEL } from "../../../../shared/documents";
import type { Attachment, FilePart } from "../../../../shared/protocol";
import { api } from "../../api";
import { Icon, kindIcon } from "../../ui/icons";
import { Button, formatBytes } from "../../ui/primitives";

/** «3 páginas», «1 hoja»: lo que de verdad ocupa el documento. */
export const pagesText = (p: { unidad: string; n: number }) => `${p.n} ${p.n === 1 ? p.unidad : `${p.unidad}s`}`;

/** Un documento que Linky armó: nombre, tamaño, Ver (visor) y Descargar. Otra versión es otra tarjeta, con lo que cambió. */
export function DocumentCard({ part, onOpen }: { part: FilePart; onOpen: (a: Attachment) => void }) {
  const { file, format, version, pages, changes } = part;
  const facts = [FORMAT_LABEL[format], ...(pages ? [pagesText(pages)] : []), formatBytes(file.size), ...(version > 1 ? [`Versión ${version}`] : [])];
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
        <a className="btn btn--ghost btn--sm" href={api.fileUrl(file.id, true)} download>
          <Icon name="download" size={15} />
          <span>Descargar</span>
        </a>
      </div>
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
