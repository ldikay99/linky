/**
 * Plantillas, agrupadas por rol: «Para ti» (lo de cada quien) y «Para líder» (lo del equipo). Cada una dice de dónde viene:
 * de fábrica (se usan y se duplican), tuya (además se edita, se comparte y se borra) o de tu líder (se usa y se duplica).
 * Quien no tiene equipo ve las de líder con candado y el motivo: sabe qué pedirle a su líder. «Usar» abre el lienzo lleno con
 * la plantilla: la persona la revisa, la cambia si quiere y la guarda; lo que le falte se marca ahí.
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
  if (t.bloqueo)
    return (
      <article className="auto auto--template is-locked" aria-label={`Plantilla ${t.titulo} (bloqueada)`}>
        <header className="auto__head">
          <span className="auto__name auto__name--plain">
            <Icon name="lock" size={16} /> {t.titulo}
          </span>
          <span className="tag template-tag is-lider">Para líder</span>
        </header>
        <p className="auto__what">{t.texto || flowWords(t.draft)}</p>
        <footer className="auto__foot">
          <span className="muted small">{t.bloqueo}</span>
        </footer>
      </article>
    );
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
        <span className="auto__tags">
          <span className={`tag template-tag is-${t.para === "lider" ? "lider" : "ti"}`}>{t.para === "lider" ? "Para líder" : "Para ti"}</span>
          <span className={`tag template-tag is-${t.origen}`}>{t.origen === "compartida" && t.de ? `De ${t.de}` : ORIGIN[t.origen]}</span>
        </span>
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
  // Primero las tuyas, luego las de tu líder y al final las de fábrica, en cada grupo.
  const rank: Record<AutomationTemplate["origen"], number> = { mia: 0, compartida: 1, fabrica: 2 };
  const sorted = (l: AutomationTemplate[]) => [...l].sort((a, b) => rank[a.origen] - rank[b.origen]);
  const groups: Array<[string, string, AutomationTemplate[]]> = [
    ["Para ti", "Lo tuyo: tus HU y Tasks, tus hojas, tu Drive, tu correo y tus avisos.", sorted(view.plantillas.filter((t) => t.para !== "lider"))],
    ["Para líder", view.deLider?.length ? "Lo del equipo: las usa tu líder. Si alguna te sirve, pídesela." : "Lo de tu equipo: sus HU y Tasks, la revisión, los sprints y las solicitudes.", sorted([...view.plantillas.filter((t) => t.para === "lider"), ...(view.deLider ?? [])])],
  ];
  return (
    <section className="auto-list auto-templates" aria-label="Plantillas">
      <h3 className="work-h3">Plantillas</h3>
      <p className="muted small">«Usar» abre tu automatización ya llena con la plantilla: la revisas, la cambias si quieres y la guardas.</p>
      {groups
        .filter(([, , l]) => l.length)
        .map(([title, hint, l]) => (
          <div key={title} className="template-group" aria-label={title} role="group">
            <h4 className="template-group__title">{title}</h4>
            <p className="muted small">{hint}</p>
            {l.map((t) => (
              <Item key={t.id} t={t} canShare={view.comparte} busy={busy === t.id} actions={actions} />
            ))}
          </div>
        ))}
    </section>
  );
}
