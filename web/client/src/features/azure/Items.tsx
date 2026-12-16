/** Una HU o Task en la lista y en el tablero, con su estado, persona, día y horas editables ahí mismo. */
import { useState, type DragEvent } from "react";
import type { AzureBoard, AzureRow } from "../../../../shared/protocol";
import type { WorkPhase } from "../../../../shared/work";
import { Icon } from "../../ui/icons";
import { Avatar, Dropdown } from "../../ui/select";
import { dayName, dayOptions, isLate, isMe, isTask, kindOf, num, otherPerson, personOptions, PHASE, phaseOptions, short, type Can } from "./lib";

export type Edit = { estado?: WorkPhase; persona?: string; dia?: string; hechas?: number; estimado?: number; sprint?: string };
export type ItemProps = {
  row: AzureRow;
  board: AzureBoard;
  can: Can;
  /** Se está escribiendo en Azure. */
  working: boolean;
  /** HU de otra persona: solo se muestra. */
  locked?: boolean;
  onEdit: (row: AzureRow, e: Edit) => void;
  onOpen: (row: AzureRow) => void;
};

export function StateChip({ row, can, working, locked, onEdit }: Pick<ItemProps, "row" | "can" | "working" | "locked" | "onEdit">) {
  if (locked || row.fase === "removido")
    return (
      <span className="az-person az-person--state">
        <span className={`opt__dot opt__dot--${row.fase}`} /> {PHASE[row.fase]}
      </span>
    );
  const options = phaseOptions(can.close);
  return (
    <Dropdown
      look="chip"
      className="az-chip az-chip--state"
      label={`Estado de #${row.id}`}
      value={row.fase as WorkPhase}
      onChange={(estado) => onEdit(row, { estado })}
      options={options.some((o) => o.value === row.fase) ? options : [...options, { value: row.fase as WorkPhase, label: PHASE[row.fase], dot: row.fase, disabled: true }]}
      disabled={working}
    />
  );
}

export function PersonChip({ row, board, can, working, locked, onEdit }: Omit<ItemProps, "onOpen">) {
  const me = isMe(row, board.yo);
  const nobody = !row.correo && row.persona === "Sin asignar";
  const face = (
    <>
      <Avatar name={nobody ? "" : row.persona} me={me} size="sm" />
      <span className="dd__text">{me ? "Yo" : row.persona}</span>
    </>
  );
  if (locked || !can.teamWrites) return <span className="az-person az-person--who">{face}</span>;
  return (
    <Dropdown
      look="chip"
      className="az-chip az-chip--person"
      label={`Persona de #${row.id}: ${me ? "yo" : row.persona}`}
      value={me ? "yo" : nobody ? "nadie" : (row.correo ?? "")}
      onChange={(persona) => onEdit(row, { persona })}
      options={personOptions(board)}
      custom={otherPerson}
      trigger={face}
      disabled={working}
    />
  );
}

export function DayChip({ row, board, working, locked, onEdit }: Omit<ItemProps, "onOpen" | "can">) {
  const late = isLate(row);
  const face = (
    <>
      <Icon name="calendar" size={13} />
      <span className="dd__text">{row.entrega ? short(row.entrega) : "Sin día"}</span>
    </>
  );
  if (locked) return row.entrega ? <span className="az-person az-person--day">{face}</span> : null;
  return (
    <Dropdown
      look="chip"
      className={`az-chip az-chip--day ${late ? "is-late" : ""}`}
      label={`Día de #${row.id}${row.entrega ? `: ${dayName(row.entrega)}${late ? ", atrasada" : ""}` : ""}`}
      value={row.entrega ?? ""}
      onChange={(dia) => onEdit(row, { dia })}
      options={dayOptions(board, row)}
      trigger={face}
      disabled={working}
    />
  );
}

/** Horas completadas de las estimadas. Al tocarlas se editan; Enter guarda y Escape deja todo igual. */
export function HoursChip({ row, working, locked, onEdit }: Pick<ItemProps, "row" | "working" | "locked" | "onEdit">) {
  const [v, setV] = useState<{ hechas: string; estimado: string } | null>(null);
  const text = `${num(row.hechas ?? 0)} / ${num(row.estimado ?? 0)} h`;
  if (locked) return <span className="az-person az-person--hours">{text}</span>;
  if (!v)
    return (
      <button type="button" className="dd dd--chip az-chip az-chip--hours" aria-label={`Horas de #${row.id}: ${num(row.hechas ?? 0)} de ${num(row.estimado ?? 0)}`} disabled={working} onClick={() => setV({ hechas: String(row.hechas ?? 0), estimado: String(row.estimado ?? 0) })}>
        <Icon name="clock" size={13} />
        <span>{text}</span>
      </button>
    );
  const read = (s: string) => Number(s.replace(",", "."));
  const save = () => {
    const [hechas, estimado] = [read(v.hechas), read(v.estimado)];
    if (![hechas, estimado].every((n) => Number.isFinite(n) && n >= 0 && n < 1000)) return;
    const e: Edit = { ...(hechas !== (row.hechas ?? 0) ? { hechas } : {}), ...(estimado !== (row.estimado ?? 0) ? { estimado } : {}) };
    setV(null);
    if (Object.keys(e).length) onEdit(row, e);
  };
  const field = (k: "hechas" | "estimado", label: string, autoFocus = false) => <input autoFocus={autoFocus} inputMode="decimal" aria-label={label} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} onFocus={(e) => e.target.select()} />;
  return (
    <form
      className="az-hours"
      data-escape
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      onKeyDown={(e) => e.key === "Escape" && setV(null)}
    >
      {field("hechas", "Horas completadas", true)}
      <span>/</span>
      {field("estimado", "Horas estimadas")}
      <button type="submit" aria-label="Guardar horas">
        <Icon name="check" size={14} />
      </button>
    </form>
  );
}

export function ItemRow({ checked, onPick, hu, ...p }: ItemProps & { checked: boolean; onPick: () => void; /** Título de su HU, cuando no está debajo de ella. */ hu?: string }) {
  const { row, locked, working, onOpen } = p;
  return (
    <div className={`az-item ${checked ? "is-picked" : ""} ${working ? "is-working" : ""}`} data-item={row.id}>
      <input type="checkbox" checked={checked} onChange={onPick} disabled={locked} aria-label={`Elegir #${row.id} ${row.titulo}`} />
      <button type="button" className="az-item__main" onClick={() => onOpen(row)}>
        <span className="az-item__title">{row.titulo}</span>
        <span className="az-item__meta">
          <span className="az-kind">{kindOf(row)}</span> #{row.id}
          {hu && ` · ${hu}`}
          {row.etiquetas.length > 0 && ` · ${row.etiquetas.join(", ")}`}
        </span>
      </button>
      <div className="az-item__edit">
        {isTask(row) && <HoursChip {...p} />}
        {isTask(row) && <DayChip {...p} />}
        <PersonChip {...p} />
        <StateChip {...p} />
      </div>
    </div>
  );
}

export const DRAG = "application/x-linky-item";

export function Card({ hu, ...p }: ItemProps & { hu?: string }) {
  const { row, locked, working, onOpen } = p;
  const start = (e: DragEvent) => {
    e.dataTransfer.setData(DRAG, String(row.id));
    e.dataTransfer.effectAllowed = "move";
  };
  return (
    <article className={`az-card ${working ? "is-working" : ""}`} draggable={!locked && !working} onDragStart={start} data-item={row.id} aria-label={`#${row.id} ${row.titulo}`}>
      <button type="button" className="az-item__main" onClick={() => onOpen(row)}>
        <span className="az-item__title">{row.titulo}</span>
        <span className="az-item__meta">
          #{row.id}
          {hu && ` · ${hu}`}
        </span>
      </button>
      <div className="az-item__edit">
        <PersonChip {...p} />
        <DayChip {...p} />
        <StateChip {...p} />
      </div>
    </article>
  );
}
