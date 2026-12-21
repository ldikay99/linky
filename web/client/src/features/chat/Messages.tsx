import { evidenceType } from "../../../../shared/evidence";
import { memo, useEffect, useId, useState } from "react";
import type { ApprovalPart, Attachment, EvidenceEdit, NoticePart, ToolPart, UiMessage } from "../../../../shared/protocol";
import { cachedUrl, getFile } from "../../fileCache";
import { Isotype, Mascot } from "../../ui/brand";
import { Icon, kindIcon } from "../../ui/icons";
import { copyText as copyToClipboard, Markdown } from "../../ui/Markdown";
import { api } from "../../api";
import { DocumentCard } from "./DocumentCard";
import { FileThumb, lookOf } from "./FileThumb";
import { MODE_LABEL } from "./PermissionPicker";
import { Button, IconButton, Spinner, formatBytes, useToast } from "../../ui/primitives";
import { Dropdown } from "../../ui/select";

function pretty(text?: string) {
  if (!text) return "";
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function ToolCard({ part }: { part: ToolPart }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`tool tool--${part.status} ${open ? "is-open" : ""}`}>
      <button type="button" className="tool__head" onClick={() => part.output && setOpen((o) => !o)} aria-expanded={open}>
        <span className="tool__state">{part.status === "running" ? <Spinner size={14} /> : <Icon name={part.status === "error" ? "alert" : "check"} size={14} strokeWidth={2} />}</span>
        <span className="tool__label">
          {part.label}
          {part.status === "running" && <span className="shimmer" aria-hidden="true" />}
        </span>
        {part.ms != null && <span className="tool__ms">{part.ms < 1000 ? `${part.ms} ms` : `${(part.ms / 1000).toFixed(1)} s`}</span>}
        {part.output && <Icon name="chevronDown" size={15} className="tool__chev" />}
      </button>
      <div className="tool__body" hidden={!open}>
        <pre>{pretty(part.output)}</pre>
      </div>
    </div>
  );
}

const APPROVAL_STATUS: Record<ApprovalPart["status"], string> = {
  pending: "Espera tu permiso",
  approved: "Permitido y aplicado",
  rejected: "No permitido: no se escribió nada",
  replaced: "Ya no aplica: otro permiso ocupó su lugar o se retiró",
  failed: "No se aplicó",
  uncertain: "Resultado incierto: hay que conciliar antes de repetir",
};

/** Un valor de la tarjeta: cada línea aparte y los enlaces http(s) como enlaces (nunca otro esquema). */
function FieldValue({ value }: { value: string }) {
  return (
    <>
      {value.split("\n").map((line, i) => (
        <span key={i} className="approval__line">
          {/^https?:\/\/\S+$/i.test(line) ? (
            <a href={line} target="_blank" rel="noopener noreferrer">
              {line}
            </a>
          ) : (
            line
          )}
        </span>
      ))}
    </>
  );
}

/** Lo que una tarjeta de Task necesita saber de la conversación para cambiar sus fotos: las fotos y las otras tarjetas pendientes. */
export type EvidenceContext = { photos: Attachment[]; cards: ApprovalPart[] };

/** Las evidencias (fotos, videos y documentos) de una Task: a qué Task van, y antes de permitir se pasan a otra, se quitan o se agregan. */
function EvidencePanel({ part, ctx, onEdit, onOpen, locked }: { part: ApprovalPart; ctx: EvidenceContext; onEdit: (approvalId: string, change: EvidenceEdit) => Promise<void>; onOpen: (a: Attachment, all: Attachment[]) => void; locked: boolean }) {
  const items = part.evidence ?? [];
  const [working, setWorking] = useState(false);
  const editable = part.status === "pending" && !part.auto && !part.blocked && !locked && !part.evidenceLocked;
  const others = ctx.cards.filter((c) => c.id !== part.id);
  const addable = ctx.photos.filter((p) => !items.some((e) => e.id === p.id));
  const run = async (change: EvidenceEdit) => {
    setWorking(true);
    try {
      await onEdit(part.id, change);
    } finally {
      setWorking(false);
    }
  };
  const asAttachment = (e: { id: string; name: string; mediaType: string }): Attachment => ctx.photos.find((p) => p.id === e.id) ?? { id: e.id, name: e.name, mediaType: e.mediaType, kind: evidenceType(e.name).kind, size: 0 };
  if (!items.length && !editable) return null;
  return (
    <div className="approval__evidence" aria-label="Evidencias">
      <p className="approval__evidence-head">
        Evidencias{part.target ? <> · van a <strong>{part.target}</strong></> : null}{part.evidenceLocked ? " · cada una va a su actividad" : ""}
      </p>
      {items.length > 0 ? (
        <ul className="evidence">
          {items.map((e) => (
            <li key={e.id} className="evidence__item">
              <EvidenceThumb photo={asAttachment(e)} onOpen={(a) => onOpen(a, items.map(asAttachment))} />
              <span className="evidence__name" title={e.name}>
                {e.name}
                {e.to && <span className="evidence__to"> → {e.to}</span>}
              </span>
              {editable && (
                <span className="evidence__actions">
                  {others.length > 0 && (
                    <Dropdown label={`Pasar ${e.name} a otra Task`} look="chip" placeholder="Pasar a otra Task" value="" disabled={working} onChange={(to) => void run({ attachmentId: e.id, to })} options={others.map((c) => ({ value: c.id, label: c.target ?? "Otra Task" }))} />
                  )}
                  <IconButton icon="x" size="sm" label={`Quitar ${e.name}`} disabled={working} onClick={() => void run({ attachmentId: e.id, to: null })} />
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">Esta Task no lleva evidencias.</p>
      )}
      {editable && addable.length > 0 && (
        <Dropdown label="Agregar una evidencia a esta Task" look="chip" className="evidence__add" placeholder="Agregar una evidencia" value="" disabled={working} onChange={(id) => void run({ attachmentId: id, to: part.id })} options={addable.map((p) => ({ value: p.id, label: p.name }))} />
      )}
    </div>
  );
}

/** Una foto se ve en miniatura; un video o un documento, con su ícono. Al tocarlo se abre en el visor. */
function EvidenceThumb({ photo, onOpen }: { photo: Attachment; onOpen: (a: Attachment) => void }) {
  const image = photo.kind === "image";
  const url = useFileUrl(photo.id, image);
  return (
    <button type="button" className="evidence__thumb" onClick={() => onOpen(photo)} aria-label={`Abrir ${photo.name}`}>
      {!image ? <Icon name={kindIcon(photo.kind)} size={22} /> : url ? <img src={url} alt="" decoding="async" /> : <span className="att__loading" aria-hidden="true" />}
    </button>
  );
}

/** Las que dejan una automatización guardada (nueva, cambiada, activada o pausada, o copiada). */
const SAVES = new Set(["automatizacion_guardar", "automatizacion_cambiar", "automatizacion_activar", "automatizacion_duplicar", "plantilla_usar"]);
/** Una automatización que el asistente guardó: su id, para abrirla en el editor. */
const savedAutomation = (p: ApprovalPart): string | null => {
  if (p.status !== "approved" || !p.result || !SAVES.has(p.toolName)) return null;
  try {
    const id = (JSON.parse(p.result) as { id?: unknown }).id;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
};

function ApprovalCard({ part, onDecide, busy, evidence, onEvidence, onOpen, onAction }: { part: ApprovalPart; onDecide: (id: string, approve: boolean) => void; busy: boolean; evidence: EvidenceContext; onEvidence: (approvalId: string, change: EvidenceEdit) => Promise<void>; onOpen: (a: Attachment, all: Attachment[]) => void; onAction: (a: NonNullable<NoticePart["action"]>, chatId?: string) => void }) {
  const saved = savedAutomation(part);
  const [choice, setChoice] = useState<boolean | null>(null);
  const titleId = useId();
  const pending = part.status === "pending";
  const working = pending && choice !== null && busy;
  const statusText = part.auto
    ? part.status === "pending"
      ? "Aplicando…"
      : part.status === "approved"
        ? `Aplicado sin preguntar · modo ${MODE_LABEL[part.auto]}`
        : APPROVAL_STATUS[part.status]
    : working
      ? choice
        ? "Aplicando…"
        : "Un momento…"
      : pending && part.blocked
        ? "No se puede permitir todavía"
        : APPROVAL_STATUS[part.status];
  const fields = part.fields ?? [];
  // Ya resuelta: basta con qué era; el resto queda en el detalle.
  const brief = !pending && part.summary.length > 3 && !fields.length;
  const bad = part.status === "failed" || part.status === "uncertain";
  return (
    <section id={`permiso-${part.id}`} className={`approval approval--${part.status}`} aria-labelledby={titleId}>
      <div className="approval__head">
        <span className="approval__icon">
          <Icon name={bad ? "alert" : part.status === "approved" ? "check" : "shield"} size={18} />
        </span>
        <div>
          <p className="approval__title" id={titleId}>
            {part.title}
          </p>
          <p className="approval__status" aria-live="polite">
            {statusText}
            {pending && !part.auto && part.why ? ` · ${part.why}` : ""}
          </p>
        </div>
      </div>
      {fields.length > 0 && part.summary[0] && <p className="approval__lead">{part.summary[0]}</p>}
      {fields.length > 0 ? (
        <dl className="approval__fields">
          {fields.map((f) => (
            <div key={f.label} className="approval__field">
              <dt>{f.label}</dt>
              <dd>
                <FieldValue value={f.value} />
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        part.summary.length > 0 && (
          <ul className="approval__summary">
            {(brief ? part.summary.slice(0, 2) : part.summary).map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        )
      )}
      {part.evidence !== undefined && <EvidencePanel part={part} ctx={evidence} onEdit={onEvidence} onOpen={onOpen} locked={busy} />}
      {!!part.warnings?.length && (
        <ul className="approval__warnings">
          {part.warnings.map((w, i) => (
            <li key={i}>
              <Icon name="info" size={14} /> {w}
            </li>
          ))}
        </ul>
      )}
      {pending && part.blocked && (
        <p className="approval__blocked">
          <Icon name="alert" size={15} /> {part.blocked}
        </p>
      )}
      {!pending && !!part.outcome?.length && (
        <div className={`approval__outcome ${bad ? "is-bad" : ""}`} role={bad ? "alert" : "status"}>
          {part.outcome.map((l, i) => (
            <p key={i}>{l}</p>
          ))}
          {saved && (
            <Button size="sm" variant="secondary" icon="branch" onClick={() => onAction("open-automation", saved)}>
              Abrir en el editor
            </Button>
          )}
        </div>
      )}
      {part.result && !pending && (
        <details className="approval__result">
          <summary>Ver detalle</summary>
          {brief && (
            <ul className="approval__summary">
              {part.summary.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ul>
          )}
          <pre>{pretty(part.result)}</pre>
        </details>
      )}
      {pending && !part.auto && (
        <div className="approval__actions">
          {!part.blocked && (
            <Button
              variant="primary"
              icon="check"
              loading={working && choice === true}
              disabled={busy}
              onClick={() => {
                setChoice(true);
                onDecide(part.id, true);
              }}
            >
              Permitir
            </Button>
          )}
          <Button
            variant="ghost"
            icon="x"
            loading={working && choice === false}
            disabled={busy}
            onClick={() => {
              setChoice(false);
              onDecide(part.id, false);
            }}
          >
            No permitir
          </Button>
        </div>
      )}
    </section>
  );
}

/** `old`: ya hay mensajes después; seguir desde aquí no aplica. */
function Notice({ part, old, onAction }: { part: NoticePart; old: boolean; onAction: (a: NonNullable<NoticePart["action"]>, chatId?: string) => void }) {
  if (part.action === "continue") {
    return (
      <div className={`notice notice--${part.tone} notice--continue`}>
        <Icon name="info" size={16} />
        <span>{part.text}</span>
        {!old && (
          <Button size="sm" onClick={() => onAction("continue")}>
            Continuar
          </Button>
        )}
      </div>
    );
  }
  if (part.action) {
    return (
      <button type="button" className={`notice notice--${part.tone} notice--action`} onClick={() => onAction(part.action!, part.chatId)}>
        <Icon name={part.action === "open-connectors" ? "plug" : part.action === "open-chat" ? "chat" : "steps"} size={16} />
        <span>{part.text}</span>
        <Icon name="arrowRight" size={15} />
      </button>
    );
  }
  return (
    <div className={`notice notice--${part.tone}`} role={part.tone === "error" ? "alert" : undefined}>
      <Icon name={part.tone === "error" ? "alert" : "info"} size={16} />
      <span>{part.text}</span>
    </div>
  );
}

/** URL local (en memoria) de un adjunto: se descarga una vez y la reusan miniatura y visor. */
function useFileUrl(id: string, enabled: boolean) {
  const [url, setUrl] = useState<string | null>(() => (enabled ? cachedUrl(id) : null));
  useEffect(() => {
    if (!enabled || url) return;
    let alive = true;
    getFile(id)
      .then((e) => alive && setUrl(e.url))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [id, enabled, url]);
  return url;
}

/** Al pasar el puntero se adelanta la descarga (y el visor de PDF, o la página ya preparada en el servidor), así abrir es inmediato. */
export function warmUp(att: Attachment) {
  if (lookOf(att) === "web") return void api.filePage(att.id).catch(() => undefined);
  void getFile(att.id).catch(() => undefined);
  if (att.kind === "pdf") void import("pdfjs-dist").catch(() => undefined);
}

/** Lo que adjuntó la persona: la foto, o la miniatura viva de su primera página con el nombre y el tamaño. */
export function AttachmentTile({ att, onOpen }: { att: Attachment; onOpen: (a: Attachment) => void }) {
  const isImg = att.kind === "image" && /^image\/(png|jpeg|gif|webp|avif|bmp|svg\+xml|x-icon)$/.test(att.mediaType);
  const url = useFileUrl(att.id, isImg);
  const drawn = !isImg && lookOf(att) !== "icon";
  return (
    <button type="button" className={`att ${isImg ? "att--image" : ""} ${drawn ? "att--doc" : ""}`} onClick={() => onOpen(att)} onPointerEnter={() => warmUp(att)} onFocus={() => warmUp(att)} title={att.name}>
      {isImg ? (
        url ? <img src={url} alt={att.name} decoding="async" /> : <span className="att__loading" aria-hidden="true" />
      ) : (
        <>
          {drawn ? (
            <FileThumb att={att} size="tile" />
          ) : (
            <span className={`att__icon att__icon--${att.kind}`}>
              <Icon name={kindIcon(att.kind)} size={20} />
            </span>
          )}
          <span className="att__meta">
            <span className="att__name">{att.name}</span>
            <span className="att__sub">{formatBytes(att.size)}</span>
          </span>
        </>
      )}
    </button>
  );
}

function copyText(m: UiMessage) {
  return (m.parts ?? []).filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n\n");
}

export const Message = memo(function Message({ m, last, streaming, busy, onDecide, onOpen, onAction, evidence, onEvidence }: { m: UiMessage; /** Es el último del chat. */ last: boolean; streaming: boolean; busy: boolean; onDecide: (id: string, a: boolean) => void; onOpen: (a: Attachment, all: Attachment[]) => void; onAction: (a: NonNullable<NoticePart["action"]>, chatId?: string) => void; evidence: EvidenceContext; onEvidence: (approvalId: string, change: EvidenceEdit) => Promise<void> }) {
  const toast = useToast();
  if (m.role === "user") {
    return (
      <div className="msg msg--user">
        {!!m.attachments?.length && (
          <div className="msg__atts">
            {m.attachments.map((a) => (
              <AttachmentTile key={a.id} att={a} onOpen={(x) => onOpen(x, m.attachments!)} />
            ))}
          </div>
        )}
        {m.text && <div className="bubble">{m.text}</div>}
      </div>
    );
  }
  const parts = m.parts ?? [];
  const lastIdx = parts.length - 1;
  const made = parts.flatMap((p) => (p.type === "file" ? [p.file] : []));
  return (
    <div className="msg msg--assistant">
      <div className="msg__avatar">{parts.length === 0 && streaming ? <Mascot size={28} mood="thinking" decorative /> : <Isotype size={28} />}</div>
      <div className="msg__content">
        {parts.length === 0 && streaming && (
          <div className="thinking" role="status" aria-label="Linky está pensando">
            <span />
            <span />
            <span />
          </div>
        )}
        {parts.map((p, i) => {
          switch (p.type) {
            case "text":
              return <Markdown key={i} text={p.text} streaming={streaming && i === lastIdx} />;
            case "tool":
              return <ToolCard key={p.id} part={p} />;
            case "approval":
              return <ApprovalCard key={p.id} part={p} onDecide={onDecide} busy={busy} evidence={evidence} onEvidence={onEvidence} onOpen={onOpen} onAction={onAction} />;
            case "notice":
              return <Notice key={i} part={p} old={!last || busy} onAction={onAction} />;
            case "file":
              return <DocumentCard key={p.file.id} part={p} onOpen={(a) => onOpen(a, made)} />;
          }
        })}
        {!streaming && copyText(m) && (
          <div className="msg__tools">
            <IconButton
              icon="copy"
              size="sm"
              label="Copiar respuesta"
              onClick={() => {
                void copyToClipboard(copyText(m)).then((ok) => toast(ok ? "ok" : "error", ok ? "Copiado." : "No se pudo copiar."));
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
});
