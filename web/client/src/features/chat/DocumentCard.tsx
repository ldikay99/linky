import "../../styles/documents.css";
import type { Attachment, FilePart } from "../../../../shared/protocol";
import { api } from "../../api";
import { Icon, kindIcon } from "../../ui/icons";
import { Button, formatBytes } from "../../ui/primitives";

const FORMAT_LABEL: Record<FilePart["format"], string> = { docx: "Word", xlsx: "Excel", pptx: "PowerPoint", pdf: "PDF", csv: "CSV", md: "Markdown" };

/** Un documento que Linky armó: nombre, tamaño, Ver (visor) y Descargar. Otra versión del mismo documento es otra tarjeta. */
export function DocumentCard({ part, onOpen }: { part: FilePart; onOpen: (a: Attachment) => void }) {
  const { file, format, version } = part;
  return (
    <section className="doc-card" aria-label={`Documento ${file.name}`}>
      <span className={`att__icon att__icon--${file.kind}`}>
        <Icon name={kindIcon(file.kind)} size={20} />
      </span>
      <div className="doc-card__meta">
        <p className="doc-card__name" title={file.name}>
          {file.name}
        </p>
        <p className="doc-card__sub">
          {FORMAT_LABEL[format]} · {formatBytes(file.size)}
          {version > 1 ? ` · Versión ${version}` : ""}
        </p>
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
    </section>
  );
}
