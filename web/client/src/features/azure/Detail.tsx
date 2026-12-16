/** Todo de una HU o Task sin salir de Linky: datos, descripción, Tasks, comentarios, código, y lo que Linky puede hacer con ella. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { AzureBoard, AzureDetail, AzurePlace, AzureRow } from "../../../../shared/protocol";
import { api } from "../../api";
import { Icon } from "../../ui/icons";
import { Button, Field, IconButton, Input, Spinner, TextArea } from "../../ui/primitives";
import { Dropdown } from "../../ui/select";
import { DayChip, HoursChip, PersonChip, StateChip, type Edit } from "./Items";
import { dayName, isMe, isTask, kindOf, PHASE, sprintOptions, type Action, type Can } from "./lib";

const DESCRIPTION = "System.Description";
/** Ya se ven arriba. */
const SHOWN = new Set([DESCRIPTION, "Microsoft.VSTS.Scheduling.StartDate", "Microsoft.VSTS.Scheduling.TargetDate", "Microsoft.VSTS.Scheduling.OriginalEstimate", "Microsoft.VSTS.Scheduling.CompletedWork"]);

export type Ask = { id: string; label: string; detail: string; prompt: string };
/** Lo que Linky hace con un item: cada una abre el chat con el pedido escrito. */
export function askAbout(r: AzureRow): Ask[] {
  const what = `${isTask(r) ? "la Task" : "la HU"} #${r.id} «${r.titulo}»`;
  return [
    { id: "refinar", label: "Refinarla", detail: "Mejora el título, la descripción y los campos.", prompt: `Refina ${what}: revisa su título, descripción y campos, y propón la versión mejorada.` },
    ...(isTask(r)
      ? [
          { id: "falta", label: "Qué falta para entregarla", detail: "Revisa horas, fechas, evidencia y reglas.", prompt: `Revisa ${what} y dime qué le falta para entregarla.` },
          { id: "preparar", label: "Preparar la entrega", detail: "Con tu actividad y tus evidencias.", prompt: `Prepara la entrega de ${what} con lo que encuentres de mi actividad y pregúntame lo que falte.` },
        ]
      : [
          { id: "tasks", label: "Proponer sus Tasks", detail: "Con título, día y horas.", prompt: `Propón las Tasks que le hacen falta a ${what}, con su título, descripción, día y horas, para que yo las apruebe.` },
          { id: "avance", label: "Resumir cómo va", detail: "Avance, horas y riesgos.", prompt: `Resume cómo va ${what}: avance de sus Tasks, horas, lo atrasado y lo que está en riesgo.` },
        ]),
  ];
}

function Section({ title, n, action, children }: { title: string; n?: number; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="az-sec">
      <header>
        <h3>
          {title}
          {n ? <span className="muted"> {n}</span> : null}
        </h3>
        {action}
      </header>
      {children}
    </section>
  );
}

type Props = {
  row: AzureRow;
  board: AzureBoard;
  /** Dónde está, si no es el proyecto del perfil. */
  place?: AzurePlace;
  can: Can;
  working: boolean;
  locked: boolean;
  /** Cambia cuando algo se escribió en Azure: se vuelve a leer. */
  stamp: number;
  onEdit: (row: AzureRow, e: Edit) => void;
  onChange: (a: Action[]) => void;
  onOpen: (row: AzureRow) => void;
  onNewTask: (hu: number) => void;
  onAsk: (prompt: string) => void;
  onSchedule?: (row: AzureRow) => void;
  onMessage?: (row: AzureRow) => void;
  onClose: () => void;
};

export function Detail({ row, board, place, can, working, locked, stamp, onEdit, onChange, onOpen, onNewTask, onAsk, onSchedule, onMessage, onClose }: Props) {
  const [d, setD] = useState<AzureDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ titulo: string; descripcion: string } | null>(null);
  const [comment, setComment] = useState("");
  const body = useRef<HTMLDivElement>(null);
  const { id } = row;

  useEffect(() => {
    setD(null);
    setEdit(null);
    setComment("");
    body.current?.scrollTo({ top: 0 });
  }, [id]);
  useEffect(() => {
    let live = true;
    setError(null);
    api.azureItem(id, place).then(
      (x) => live && setD(x),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [id, stamp, place?.org]);

  const description = d?.campos.find((c) => c.referencia === DESCRIPTION)?.valor ?? "";
  const fields = d?.campos.filter((c) => !SHOWN.has(c.referencia)) ?? [];
  const chip = { row, board, can, working, locked, onEdit };
  const saveText = () => {
    if (!edit) return;
    const titulo = edit.titulo.trim();
    const text = edit.descripcion.trim();
    const changes = { ...(titulo && titulo !== row.titulo ? { titulo } : {}), ...(text && text !== description ? { descripcion: text } : {}) };
    setEdit(null);
    if (Object.keys(changes).length) onChange([{ accion: "cambiar", ids: [id], ...changes }]);
  };

  return (
    <div className="az-detail">
      <header className="az-detail__head">
        <p className="az-item__meta">
          <span className="az-kind">{kindOf(row)}</span>{" "}
          <a href={row.url} target="_blank" rel="noreferrer noopener">
            #{id} en Azure <Icon name="external" size={12} />
          </a>
        </p>
        <div className="sheet__actions">
          {!locked && !edit && <IconButton icon="pencil" size="sm" label="Editar título y descripción" side="bottom" disabled={!d} onClick={() => setEdit({ titulo: row.titulo, descripcion: description })} />}
          <IconButton icon="x" size="sm" label="Cerrar detalle" side="bottom" onClick={onClose} />
        </div>
      </header>
      <div className="az-detail__body" ref={body}>
        {edit ? (
          <form
            className="az-edit"
            onSubmit={(e) => {
              e.preventDefault();
              saveText();
            }}
          >
            <Field label="Título">{(f) => <Input id={f} value={edit.titulo} maxLength={255} required autoFocus onChange={(e) => setEdit({ ...edit, titulo: e.target.value })} />}</Field>
            <Field label="Descripción">{(f) => <TextArea id={f} rows={9} value={edit.descripcion} onChange={(e) => setEdit({ ...edit, descripcion: e.target.value })} />}</Field>
            <div className="az-form__actions">
              <Button variant="ghost" size="sm" type="button" onClick={() => setEdit(null)}>
                Cancelar
              </Button>
              <Button variant="primary" size="sm" type="submit">
                Guardar
              </Button>
            </div>
          </form>
        ) : (
          <h2 className="az-detail__title">{row.titulo}</h2>
        )}
        <div className="az-detail__chips">
          <StateChip {...chip} />
          <PersonChip {...chip} />
          {isTask(row) && <DayChip {...chip} />}
          {isTask(row) && <HoursChip {...chip} />}
          {locked ? <span className="az-person">{row.sprint}</span> : <Dropdown look="chip" className="az-chip" label={`Sprint de #${id}`} value={row.sprint} onChange={(sprint) => onEdit(row, { sprint })} options={sprintOptions(board)} placeholder={row.sprint} disabled={working} />}
          {working && <Spinner size={14} />}
        </div>
        {row.etiquetas.length > 0 && (
          <p className="az-detail__tags">
            {row.etiquetas.map((t) => (
              <span key={t} className="tag">
                {t}
              </span>
            ))}
          </p>
        )}

        <Section title="Con Linky">
          <div className="az-asks">
            {askAbout(row).map((a) => (
              <button key={a.id} type="button" onClick={() => onAsk(a.prompt)}>
                <Icon name="chat" size={15} />
                <span>
                  {a.label}
                  <small>{a.detail}</small>
                </span>
              </button>
            ))}
            {!locked && onSchedule && (
              <button type="button" onClick={() => onSchedule(row)}>
                <Icon name="clock" size={15} />
                <span>
                  Programar un cambio
                  <small>El día y a la hora que elijas.</small>
                </span>
              </button>
            )}
            {onMessage && !isMe(row, board.yo) && row.correo && (
              <button type="button" onClick={() => onMessage(row)}>
                <Icon name="message" size={15} />
                <span>
                  Escribirle a {row.persona.split(" ")[0]}
                  <small>Por el chat de Linky.</small>
                </span>
              </button>
            )}
          </div>
        </Section>

        {error && (
          <p className="hours-note hours-note--warn">
            <Icon name="alert" size={14} /> {error}
          </p>
        )}
        {!d && !error && (
          <p className="muted small az-loading">
            <Spinner size={14} /> Leyendo el detalle.
          </p>
        )}
        {d && (
          <>
            {!edit && (
              <Section title="Descripción">
                <p className="az-text">{description || <span className="muted">Sin descripción.</span>}</p>
              </Section>
            )}
            {!isTask(row) && (
              <Section
                title="Tasks"
                n={d.tasks.length}
                action={
                  row.fase !== "cerrado" && (
                    <Button size="sm" icon="plus" onClick={() => onNewTask(id)}>
                      Task
                    </Button>
                  )
                }
              >
                {d.tasks.map((t) => (
                  <button key={t.id} type="button" className="az-line" onClick={() => onOpen(t)}>
                    <span className={`opt__dot opt__dot--${t.fase}`} title={PHASE[t.fase]} />
                    <span>{t.titulo}</span>
                    <small>{isMe(t, board.yo) ? "Yo" : t.persona}</small>
                  </button>
                ))}
                {!d.tasks.length && <p className="muted small">Aún no tiene Tasks.</p>}
                {d.otrasTasks ? <p className="muted small">Y {d.otrasTasks} de otras personas.</p> : null}
              </Section>
            )}
            <Section title="Comentarios" n={d.comentarios.length}>
              {d.comentarios.map((c, i) => (
                <article key={i} className="az-comment">
                  <header>
                    <strong>{c.de}</strong> <span className="muted small">{c.dia && dayName(c.dia)}</span>
                  </header>
                  <p className="az-text">{c.texto}</p>
                </article>
              ))}
              {!locked && (
                <form
                  className="az-say"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!comment.trim()) return;
                    onChange([{ accion: "cambiar", ids: [id], comentario: comment.trim() }]);
                    setComment("");
                  }}
                >
                  <TextArea rows={2} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Escribe un comentario" aria-label="Comentario nuevo" maxLength={4000} />
                  <Button size="sm" type="submit" disabled={!comment.trim() || working}>
                    Comentar
                  </Button>
                </form>
              )}
            </Section>
            {d.prs.length + d.commits.length > 0 && (
              <Section title="Código" n={d.prs.length + d.commits.length}>
                {d.prs.map((p) => (
                  <a key={p.id} className="az-line" href={p.url} target="_blank" rel="noreferrer noopener">
                    <Icon name="branch" size={14} />
                    <span>
                      PR {p.id} {p.titulo}
                    </span>
                    <small>{p.estado}</small>
                  </a>
                ))}
                {d.commits.map((c) => (
                  <a key={c.sha} className="az-line" href={c.url} target="_blank" rel="noreferrer noopener">
                    <Icon name="code" size={14} />
                    <span>{c.sha}</span>
                  </a>
                ))}
              </Section>
            )}
            {d.adjuntos.length + d.enlaces.length > 0 && (
              <Section title="Adjuntos y enlaces" n={d.adjuntos.length + d.enlaces.length}>
                {d.adjuntos.map((a, i) => (
                  <p key={i} className="az-line">
                    <Icon name="paperclip" size={14} />
                    <span>{a}</span>
                  </p>
                ))}
                {d.enlaces
                  .filter((u) => /^https?:\/\//i.test(u))
                  .map((u) => (
                    <a key={u} className="az-line" href={u} target="_blank" rel="noreferrer noopener">
                      <Icon name="external" size={14} />
                      <span>{u}</span>
                    </a>
                  ))}
              </Section>
            )}
            {(fields.length > 0 || d.creadaPor) && (
              <Section title="Campos">
                <dl className="az-fields">
                  {[...fields.map((f) => [f.campo, f.valor]), ...(d.entregaReal ? [["Entrega real", dayName(d.entregaReal)]] : []), ...(d.creadaPor ? [["Creada por", d.creadaPor]] : [])].map(([k, v], i) => (
                    <div key={i}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
              </Section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
