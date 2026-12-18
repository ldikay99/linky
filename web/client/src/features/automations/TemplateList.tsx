/**
 * Plantillas: las de fábrica (se usan y se duplican), las propias (además se editan, se comparten y se borran) y las que
 * comparte el líder (se usan y se duplican). «Usar» crea con un clic la automatización de la persona, ya configurada;
 * si a la plantilla le falta el día y la hora, se piden ahí mismo.
 */
import { useRef, useState } from "react";
import type { AutomationTemplate, TemplatesView } from "../../../../shared/work";
import { ymd } from "./form";
import { Menu, type MenuItem } from "../../ui/floating";
import { Icon, type IconName } from "../../ui/icons";
import { Button, Field, IconButton, Input } from "../../ui/primitives";
import { doWords, whenWords } from "./words";

export type TemplateActions = {
  onUse: (t: AutomationTemplate, extra?: { dia?: string; hora?: string }) => Promise<void>;
  onDuplicate: (t: AutomationTemplate) => void;
  onEdit: (t: AutomationTemplate) => void;
  onShare: (t: AutomationTemplate, compartir: boolean) => void;
  onDelete: (t: AutomationTemplate) => void;
};

const ORIGIN: Record<AutomationTemplate["origen"], string> = { fabrica: "De fábrica", mia: "Tuya", compartida: "De tu líder" };

function Item({ t, canShare, busy, actions }: { t: AutomationTemplate; canShare: boolean; busy: boolean; actions: TemplateActions }) {
  const [menu, setMenu] = useState(false);
  const [asking, setAsking] = useState(false);
  const [dia, setDia] = useState(ymd(new Date(Date.now() + 86_400_000)));
  const [hora, setHora] = useState(t.draft.cuando.tipo === "una_vez" ? t.draft.cuando.hora : "09:00");
  const more = useRef<HTMLSpanElement>(null);
  const mine = t.origen === "mia";
  const items: MenuItem[] = [
    { id: "dup", label: "Duplicar", icon: "copy", onSelect: () => actions.onDuplicate(t) },
    ...(mine
      ? [
          { id: "edit", label: "Editar", icon: "pencil" as const, onSelect: () => actions.onEdit(t) },
          ...(canShare ? [{ id: "share", label: t.compartida ? "Dejar de compartir" : "Compartir con mi equipo", icon: "people" as IconName, onSelect: () => actions.onShare(t, !t.compartida) }] : []),
          { id: "sep", separator: true as const },
          { id: "del", label: "Borrar", icon: "trash" as const, danger: true, onSelect: () => actions.onDelete(t) },
        ]
      : []),
  ];
  const use = () => (t.falta.length ? setAsking(true) : void actions.onUse(t));
  return (
    <article className="auto auto--template" aria-label={`Plantilla ${t.titulo}`}>
      <header className="auto__head">
        <span className="auto__name auto__name--plain">
          <Icon name={t.icono as IconName} size={16} /> {t.titulo}
        </span>
        <span className={`tag template-tag is-${t.origen}`}>{t.origen === "compartida" && t.de ? `De ${t.de}` : ORIGIN[t.origen]}</span>
      </header>
      <p className="auto__what">{t.texto || `${whenWords(t.draft.cuando)}. ${doWords(t.draft.hacer).replace(/\.+$/, "")}.`}</p>
      {asking && (
        <div className="template-ask">
          <p className="field__hint">Esta corre una sola vez y su hora ya pasó: di cuándo.</p>
          <div className="form-grid">
            <Field label="Día">{(id) => <Input id={id} type="date" value={dia} onChange={(e) => setDia(e.target.value)} />}</Field>
            <Field label="Hora">{(id) => <Input id={id} type="time" value={hora} onChange={(e) => setHora(e.target.value)} />}</Field>
          </div>
        </div>
      )}
      <footer className="auto__foot">
        <span className="muted small">
          {mine && t.compartida ? "Compartida con tu equipo" : t.origen === "fabrica" ? "No se cambia: duplícala para hacer la tuya" : t.origen === "compartida" ? "La usas tal cual o la duplicas" : ""}
          {t.usada && `${(mine && t.compartida) || t.origen !== "mia" ? " · " : ""}Ya la usas`}
        </span>
        <span className="auto__actions">
          {asking && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAsking(false)}>
              Cancelar
            </Button>
          )}
          <Button size="sm" variant="primary" loading={busy} onClick={asking ? () => void actions.onUse(t, { dia, hora }) : use} aria-label={`Usar ${t.titulo}`}>
            {asking ? "Crear" : "Usar"}
          </Button>
          <span ref={more}>
            <IconButton icon="more" size="sm" label={`Más acciones de la plantilla ${t.titulo}`} tooltip={false} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)} />
          </span>
        </span>
        <Menu anchor={more} open={menu} onClose={() => setMenu(false)} items={items} side="bottom" align="end" />
      </footer>
    </article>
  );
}

export function TemplateList({ view, busy, actions }: { view: TemplatesView; busy: string | null; actions: TemplateActions }) {
  const groups: Array<[string, AutomationTemplate[]]> = [
    ["Tus plantillas", view.plantillas.filter((t) => t.origen === "mia")],
    ["De tu líder", view.plantillas.filter((t) => t.origen === "compartida")],
    ["De fábrica", view.plantillas.filter((t) => t.origen === "fabrica")],
  ];
  return (
    <section className="auto-list auto-templates" aria-label="Plantillas">
      <h3 className="work-h3">Plantillas</h3>
      <p className="muted small">Un clic en «Usar» crea tu automatización ya lista; después la cambias como quieras.</p>
      {groups
        .filter(([, l]) => l.length)
        .map(([title, l]) => (
          <div key={title} className="template-group" aria-label={title} role="group">
            <h4 className="template-group__title">{title}</h4>
            {l.map((t) => (
              <Item key={t.id} t={t} canShare={view.comparte} busy={busy === t.id} actions={actions} />
            ))}
          </div>
        ))}
    </section>
  );
}
