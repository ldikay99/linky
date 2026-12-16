/** #123 en un mensaje o una automatización: al tocarlo muestra la HU o Task sin salir de donde está la persona. */
import { useEffect, useState, type ReactNode } from "react";
import type { AzureDetail } from "../../../../shared/protocol";
import { api } from "../../api";
import { Icon } from "../../ui/icons";
import { Button, IconButton, Overlay, Spinner } from "../../ui/primitives";

const PHASE = { planeado: "Planeado", en_curso: "En curso", entregado: "Entregado", cerrado: "Cerrado", removido: "Removido" } as const;

function Peek({ id, open, onClose }: { id: number; open: boolean; onClose: () => void }) {
  const [item, setItem] = useState<AzureDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setError(null);
    api.azureItem(id).then(setItem, (e) => setError((e as Error).message));
  }, [open, id]);
  const description = item?.campos.find((c) => c.referencia === "System.Description")?.valor;
  return (
    <Overlay open={open} onClose={onClose} label={`#${id}`}>
      <div className="peek">
        <header>
          <strong>#{id}</strong>
          {item && <span className={`tag az-phase az-phase--${item.fase}`}>{PHASE[item.fase]}</span>}
          <IconButton icon="x" size="sm" label="Cerrar" onClick={onClose} />
        </header>
        {error ? (
          <p className="hours-note hours-note--warn">
            <Icon name="alert" size={14} /> {error}
          </p>
        ) : !item ? (
          <div className="center pad">
            <Spinner size={18} />
          </div>
        ) : (
          <>
            <h3>{item.titulo}</h3>
            <p className="muted small">{[item.tipo === "User Story" ? "HU" : item.tipo, item.persona, item.sprint, item.entrega ? `entrega ${item.entrega}` : ""].filter(Boolean).join(" · ")}</p>
            {description && <p className="peek__text">{description}</p>}
            <div className="work-actions">
              <a className="btn btn--secondary btn--sm" href={item.url} target="_blank" rel="noreferrer noopener">
                <Icon name="external" size={15} />
                <span>Abrir en Azure</span>
              </a>
              <Button size="sm" variant="primary" onClick={onClose}>
                Cerrar
              </Button>
            </div>
          </>
        )}
      </div>
    </Overlay>
  );
}

export function ItemLink({ id }: { id: number }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="item-link" onClick={() => setOpen(true)}>
        #{id}
      </button>
      <Peek id={id} open={open} onClose={() => setOpen(false)} />
    </>
  );
}

const REF = /(^|[^\w#&/])#(\d{2,9})\b/g;
/** IDs escritos como #123 en un texto. */
export const refsIn = (text: string) => [...new Set([...text.matchAll(REF)].map((m) => Number(m[2])))].slice(0, 20);

/** El texto con sus #123 como enlaces. */
export function TextWithItems({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let from = 0;
  for (const m of text.matchAll(REF)) {
    const at = m.index + m[1].length;
    out.push(text.slice(from, at), <ItemLink key={at} id={Number(m[2])} />);
    from = at + m[2].length + 1;
  }
  out.push(text.slice(from));
  return <>{out}</>;
}
