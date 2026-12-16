/** Diálogos del panel de Azure: la propuesta antes de escribir, su resultado y los formularios de cada acción. */
import { useState } from "react";
import type { AzureApplied, AzureBoard, AzureProposal, AzureRow } from "../../../../shared/protocol";
import { Icon } from "../../ui/icons";
import { Button, Field, Input, Select, TextArea } from "../../ui/primitives";
import { Dropdown } from "../../ui/select";
import { isTask, otherPerson, personOptions, sprintOptions, type Action, type Can } from "./lib";

export type FormKind = "hu" | "task" | "sprint" | "editar" | "mover" | "asignar" | "clonar" | "etiquetar";
const TITLES: Record<FormKind, string> = { hu: "Nueva HU", task: "Nueva Task", sprint: "Sprints", editar: "Editar", mover: "Mover de sprint", asignar: "Asignar", clonar: "Clonar", etiquetar: "Etiquetas" };

export function Proposal({ proposal, busy, onApply, onClose }: { proposal: AzureProposal; busy: boolean; onApply: () => void; onClose: () => void }) {
  const blocked = proposal.bloqueos.length > 0;
  const n = proposal.cambios.length;
  return (
    <div className="az-form">
      <h3>{blocked ? "Falta algo para poder hacerlo" : n ? `Así quedaría en Azure (${n} cambio${n === 1 ? "" : "s"})` : "No hay nada que cambiar"}</h3>
      {proposal.bloqueos.map((b) => (
        <p key={b} className="hours-note hours-note--warn">
          <Icon name="alert" size={14} /> {b}
        </p>
      ))}
      {proposal.avisos.map((b) => (
        <p key={b} className="hours-note">
          <Icon name="info" size={14} /> {b}
        </p>
      ))}
      {!blocked && n > 0 && (
        <ul className="az-changes">
          {proposal.cambios.map((c, i) => (
            <li key={i}>{c}</li>
          ))}
        </ul>
      )}
      <div className="az-form__actions">
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          {blocked || !n ? "Volver" : "Cancelar"}
        </Button>
        {!blocked && n > 0 && (
          <Button variant="primary" loading={busy} onClick={onApply} data-autofocus>
            Aplicar en Azure
          </Button>
        )}
      </div>
    </div>
  );
}

export function Result({ result, onClose }: { result: AzureApplied; onClose: () => void }) {
  const bad = result.resultados.filter((r) => !r.ok).length;
  return (
    <div className="az-form">
      <h3>{bad ? `${result.resultados.length - bad} de ${result.resultados.length} cambios quedaron en Azure` : "Listo, quedó en Azure"}</h3>
      <ul className="az-changes">
        {result.resultados.map((r, i) => (
          <li key={i} className={r.ok ? "is-ok" : "is-bad"}>
            <Icon name={r.ok ? "check" : "alert"} size={14} />
            <span>
              {r.url && r.id ? (
                <a href={r.url} target="_blank" rel="noreferrer noopener">
                  #{r.id}
                </a>
              ) : null}{" "}
              {r.detalle}
            </span>
          </li>
        ))}
      </ul>
      <div className="az-form__actions">
        <Button variant="primary" onClick={onClose} data-autofocus>
          Cerrar
        </Button>
      </div>
    </div>
  );
}

type Props = {
  kind: FormKind;
  board: AzureBoard;
  picked: AzureRow[];
  /** HU donde va una Task nueva, si se pidió desde ella. */
  under?: number;
  can: Can;
  busy: boolean;
  onSubmit: (a: Action[]) => void;
  onClose: () => void;
};

const YES_NO = [
  { value: "si", label: "Sí" },
  { value: "no", label: "No, solo la HU" },
];

export function ActionForm({ kind, board, picked, under, can, busy, onSubmit, onClose }: Props) {
  const one = picked.length === 1 ? picked[0] : undefined;
  const editing = kind === "editar" ? one : undefined;
  const pickedHu = picked.find((p) => !isTask(p));
  const next = board.sprints.find((s) => board.sprint && s.inicio > board.sprint.start)?.nombre;
  const [v, setV] = useState<Record<string, string>>({
    titulo: editing?.titulo ?? "",
    sprint: kind === "hu" ? (board.sprint?.name ?? "") : kind === "mover" || kind === "clonar" ? (next ?? board.sprint?.name ?? "") : "",
    hu: String(under ?? pickedHu?.id ?? board.hus.find((h) => h.fase !== "cerrado")?.id ?? ""),
    persona: "",
    dia: editing?.entrega ?? "",
    estimado: editing?.estimado !== undefined ? String(editing.estimado) : "",
    hechas: editing?.hechas !== undefined ? String(editing.hechas) : "",
    modo: "crear",
    con_tasks: "si",
  });
  const [off, setOff] = useState<string[]>([]);
  const set = (k: string) => (value: string) => setV((x) => ({ ...x, [k]: value }));
  const input = (k: string, label: string, extra: Record<string, unknown> = {}, hint?: string) => (
    <Field label={label} hint={hint}>
      {(id) => <Input id={id} value={v[k] ?? ""} onChange={(e) => set(k)(e.target.value)} {...extra} />}
    </Field>
  );
  const sprintField = (label: string) => <Field label={label}>{(id) => <Select id={id} value={v.sprint} onChange={set("sprint")} options={sprintOptions(board)} />}</Field>;
  const personField = (empty: string) => {
    const people = personOptions(board, kind === "asignar");
    return (
      <Field label="Persona">
        {(id) => <Dropdown id={id} value={v.persona} onChange={set("persona")} options={empty === "Yo" ? people.map((p) => (p.value === "yo" ? { ...p, value: "" } : p)) : [{ value: "", label: empty }, ...people]} custom={otherPerson} />}
      </Field>
    );
  };
  const tasksField = (label: string) => <Field label={label}>{(id) => <Select id={id} value={v.con_tasks} onChange={set("con_tasks")} options={YES_NO} />}</Field>;
  const description = (hint?: string) => (
    <Field label="Descripción" hint={hint}>
      {(id) => <TextArea id={id} rows={5} value={v.descripcion ?? ""} onChange={(e) => set("descripcion")(e.target.value)} />}
    </Field>
  );

  const ids = picked.map((p) => p.id);
  const tagsNow = [...new Set(picked.flatMap((p) => p.etiquetas))];
  const n = (k: string) => (v[k]?.trim() ? Number(v[k].replace(",", ".")) : undefined);
  const t = (k: string) => v[k]?.trim() || undefined;
  const build = (): Action[] => {
    if (kind === "hu") return [{ accion: "crear_hu", titulo: t("titulo"), descripcion: t("descripcion"), persona: t("persona"), sprint: t("sprint") }];
    if (kind === "task") return [{ accion: "crear_task", hu: Number(v.hu), titulo: t("titulo"), descripcion: t("descripcion"), persona: can.teamWrites ? t("persona") : undefined, dia: t("dia"), estimado: n("estimado") }];
    if (kind === "mover") return [{ accion: "cambiar", ids, sprint: t("sprint"), con_tasks: v.con_tasks === "si" }];
    if (kind === "asignar") return [{ accion: "cambiar", ids, persona: t("persona") ?? "yo" }];
    if (kind === "etiquetar") {
      const add = (t("etiquetas") ?? "").split(/[,;]/).map((x) => x.trim()).filter(Boolean);
      return [{ accion: "cambiar", ids, ...(add.length ? { etiquetas: add } : {}), ...(off.length ? { quitar_etiquetas: off } : {}) }];
    }
    if (kind === "clonar") return [{ accion: "clonar", ids, sprint: t("sprint"), titulo: one ? t("titulo") : undefined, persona: t("persona"), con_tasks: v.con_tasks === "si" }];
    if (kind === "sprint") {
      if (v.modo === "pendientes") return [{ accion: "mover_pendientes", desde: board.sprint?.name, hacia: t("sprint") }];
      if (v.modo === "borrar") return [{ accion: "borrar_sprint", sprint: t("sprint") }];
      const what = { nombre: t("nombre"), inicio: t("inicio"), fin: t("fin") };
      return [v.modo === "crear" ? { accion: "crear_sprint", ...what } : { accion: "cambiar_sprint", sprint: t("sprint"), ...what }];
    }
    const was = editing!;
    return [
      {
        accion: "cambiar",
        ids,
        titulo: t("titulo") !== was.titulo ? t("titulo") : undefined,
        descripcion: t("descripcion"),
        comentario: t("comentario"),
        ...(isTask(was) ? { dia: t("dia") !== was.entrega ? t("dia") : undefined, estimado: n("estimado") !== was.estimado ? n("estimado") : undefined, hechas: n("hechas") !== was.hechas ? n("hechas") : undefined } : {}),
      },
    ];
  };
  const modes = [
    { value: "crear", label: "Crear uno" },
    { value: "cambiar", label: "Cambiar nombre o fechas" },
    { value: "pendientes", label: `Pasar lo pendiente de ${board.sprint?.name ?? "este sprint"} a otro` },
    { value: "borrar", label: "Borrar uno vacío" },
  ];

  return (
    <form
      className="az-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(build());
      }}
    >
      <h3>
        {TITLES[kind]}
        {picked.length > 0 && !["hu", "task", "sprint"].includes(kind) && <span className="muted small"> {one ? `#${one.id} ${one.titulo}` : `${picked.length} items`}</span>}
      </h3>
      {kind === "task" && (
        <Field label="HU">
          {(id) => <Select id={id} value={v.hu} onChange={set("hu")} options={board.hus.filter((h) => h.fase !== "cerrado" || h.id === under).map((h) => ({ value: String(h.id), label: h.titulo, detail: `#${h.id} · ${h.persona}`, dot: h.fase }))} />}
        </Field>
      )}
      {(kind === "hu" || kind === "task" || kind === "editar") && input("titulo", "Título", { required: true, maxLength: 255, "data-autofocus": true })}
      {(kind === "hu" || kind === "task") && description()}
      {kind === "editar" && description("Vacía, se queda la que tiene. Si escribes, la reemplaza.")}
      {kind === "clonar" && one && input("titulo", "Título", { maxLength: 255, placeholder: one.titulo }, "Vacío, conserva el del original.")}
      {(kind === "hu" || kind === "mover" || kind === "clonar") && sprintField("Sprint")}
      {(kind === "mover" || kind === "clonar") && pickedHu && tasksField(kind === "mover" ? "¿Mover también sus Tasks pendientes?" : "¿Clonar también sus Tasks?")}
      {(kind === "asignar" || kind === "hu" || (kind === "task" && can.teamWrites)) && personField("Yo")}
      {kind === "clonar" && can.teamWrites && personField("La del original")}
      {kind === "etiquetar" && (
        <>
          {input("etiquetas", "Agregar", { placeholder: "Separadas por comas", "data-autofocus": true })}
          {tagsNow.length > 0 && <Field label="Quitar">{(id) => <Dropdown id={id} multiple value={off} onChange={setOff} options={tagsNow.map((x) => ({ value: x, label: x }))} placeholder="Ninguna" />}</Field>}
        </>
      )}
      {(kind === "task" || (editing && isTask(editing))) && (
        <div className="form-grid">
          {input("dia", "Día", { type: "date", min: board.sprint?.start, max: board.sprint?.finish })}
          {input("estimado", "Horas estimadas", { inputMode: "decimal" })}
          {editing && input("hechas", "Horas completadas", { inputMode: "decimal" })}
        </div>
      )}
      {kind === "editar" && <Field label="Comentario">{(id) => <TextArea id={id} rows={2} value={v.comentario ?? ""} onChange={(e) => set("comentario")(e.target.value)} />}</Field>}
      {kind === "sprint" && (
        <>
          <Field label="Qué hacer">
            {(id) => <Select id={id} value={v.modo} onChange={(m) => setV((x) => ({ ...x, modo: m, sprint: m === "cambiar" ? (board.sprint?.name ?? "") : (next ?? board.sprint?.name ?? "") }))} options={modes} />}
          </Field>
          {v.modo !== "crear" && sprintField(v.modo === "pendientes" ? "Pasarlo a" : "Sprint")}
          {(v.modo === "crear" || v.modo === "cambiar") && (
            <>
              {input("nombre", "Nombre", { maxLength: 80 }, v.modo === "crear" ? "Vacío, sigue la numeración del último." : "Vacío, no cambia.")}
              <div className="form-grid">
                {input("inicio", "Inicio", { type: "date" })}
                {input("fin", "Fin", { type: "date" })}
              </div>
              {v.modo === "crear" && <p className="muted small">Sin fechas, empieza al terminar el último y dura lo mismo.</p>}
            </>
          )}
        </>
      )}
      <div className="az-form__actions">
        <Button variant="ghost" type="button" onClick={onClose} disabled={busy}>
          Cancelar
        </Button>
        <Button variant="primary" type="submit" loading={busy}>
          Ver cómo quedaría
        </Button>
      </div>
    </form>
  );
}
