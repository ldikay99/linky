/**
 * Plantillas: las de fábrica (se usan y se duplican), las propias (además se editan, se comparten y se borran) y las que
 * comparte el líder (se usan y se duplican). «Usar» abre el editor lleno con la plantilla: la persona la revisa, la cambia
 * si quiere y la guarda; lo que le falte (el día de una que ya pasó) se marca ahí.
 */
import { useRef, useState } from "react";
import type { AutomationTemplate, TemplatesView } from "../../../../shared/work";
import { Menu, type MenuItem } from "../../ui/floating";
import { Icon, type IconName } from "../../ui/icons";
import { Button, IconButton } from "../../ui/primitives";
import { flowWords } from "./words";

export type TemplateActions = {
  onUse: (t: AutomationTemplate) => void;
  onDuplicate: (t: AutomationTemplate) => void;
  onEdit: (t: AutomationTemplate) => void;
  onShare: (t: AutomationTemplate, compartir: boolean) => void;
  onDelete: (t: AutomationTemplate) => void;
};

/** Lo que pide al usarla, además de revisarla. */
const ASKS = [
  { gap: "carpeta" as const, text: "Pide la carpeta de Drive" },
  { gap: "hoja" as const, text: "Pide la hoja que mira" },
];
const ORIGIN: Record<AutomationTemplate["origen"], string> = { fabrica: "De fábrica", mia: "Tuya", compartida: "De tu líder" };

function Item({ t, canShare, busy, actions }: { t: AutomationTemplate; canShare: boolean; busy: boolean; actions: TemplateActions }) {
  const [menu, setMenu] = useState(false);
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
  return (
    <article className="auto auto--template" aria-label={`Plantilla ${t.titulo}`}>
      <header className="auto__head">
        <span className="auto__name auto__name--plain">
          <Icon name={t.icono as IconName} size={16} /> {t.titulo}
        </span>
        <span className={`tag template-tag is-${t.origen}`}>{t.origen === "compartida" && t.de ? `De ${t.de}` : ORIGIN[t.origen]}</span>
      </header>
      <p className="auto__what">{t.texto || flowWords(t.draft)}</p>
      <footer className="auto__foot">
        <span className="muted small">
          {mine && t.compartida ? "Compartida con tu equipo" : t.origen === "fabrica" ? "No se cambia: duplícala para hacer la tuya" : t.origen === "compartida" ? "La usas tal cual o la duplicas" : ""}
          {t.usada && `${(mine && t.compartida) || t.origen !== "mia" ? " · " : ""}Ya la usas`}
          {ASKS.filter((g) => t.falta.includes(g.gap)).map((g) => ` · ${g.text}`)}
        </span>
        <span className="auto__actions">
          <Button size="sm" variant="primary" loading={busy} onClick={() => actions.onUse(t)} aria-label={`Usar ${t.titulo}`}>
            Usar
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
      <p className="muted small">«Usar» abre tu automatización ya llena con la plantilla: la revisas, la cambias si quieres y la guardas.</p>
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
