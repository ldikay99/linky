import { useMemo, useRef, useState, type ReactNode } from "react";
import type { ConnectorState, ConversationSummary, SessionInfo } from "../../../../shared/protocol";
import { MSG } from "../../../../shared/messages";
import { ROLE_LABEL, canManagePeople, isAdmin, roleCan } from "../../../../shared/roles";
import { LIMITS, Schemas } from "../../../../shared/schemas";
import { EmptyState, Isotype, Logotype } from "../../ui/brand";
import { Menu, Tooltip, type MenuItem } from "../../ui/floating";
import { Icon, type IconName } from "../../ui/icons";
import { THEMES, currentTheme, setTheme } from "../../ui/theme";
import { IconButton, StatusDot, useConfirm, useToast } from "../../ui/primitives";

function groupOf(ts: number) {
  const day = 86_400_000;
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const t0 = start.getTime();
  if (ts >= t0) return "Hoy";
  if (ts >= t0 - day) return "Ayer";
  if (ts >= t0 - 7 * day) return "Últimos 7 días";
  if (ts >= t0 - 30 * day) return "Últimos 30 días";
  return "Anteriores";
}

function Row({ c, active, working, unseen, onOpen, onRename, onDelete }: { c: ConversationSummary; active: boolean; working: boolean; unseen: boolean; onOpen: () => void; onRename: (t: string) => void; onDelete: () => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(c.title);
  const [confirm, setConfirm] = useState(false);
  const toast = useToast();
  const save = () => {
    const r = Schemas.rename.safeParse({ title: value });
    if (!r.success) {
      toast("error", r.error.issues[0].message);
      return;
    }
    if (r.data.title !== c.title) onRename(r.data.title);
    setEditing(false);
  };
  if (editing) {
    return (
      <form
        className="conv conv--editing"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <input
          className="conv__input"
          value={value}
          autoFocus
          maxLength={LIMITS.titleChars}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => setEditing(false)}
          onKeyDown={(e) => e.key === "Escape" && setEditing(false)}
          aria-label="Nuevo título"
        />
      </form>
    );
  }
  return (
    <div className={`conv ${active ? "is-active" : ""}`} onMouseLeave={() => setConfirm(false)}>
      <button type="button" className="conv__open" onClick={onOpen} title={c.title}>
        <span className="conv__title">{c.title}</span>
        {working ? (
          <span className="conv__working" role="img" aria-label="Trabajando" title="Linky está trabajando en este chat">
            <span />
            <span />
            <span />
          </span>
        ) : (
          unseen && <span className="conv__unseen" role="img" aria-label="Respuesta nueva" title="Terminó mientras estabas en otro chat" />
        )}
      </button>
      <div className="conv__actions">
        {confirm ? (
          <button type="button" className="conv__confirm" onClick={onDelete} autoFocus onBlur={() => setConfirm(false)}>
            Borrar
          </button>
        ) : (
          <>
            <IconButton
              icon="pencil"
              size="sm"
              label="Renombrar"
              onClick={() => {
                setValue(c.title);
                setEditing(true);
              }}
            />
            <IconButton icon="trash" size="sm" label="Borrar" onClick={() => setConfirm(true)} />
          </>
        )}
      </div>
    </div>
  );
}

/** Un módulo en la barra, con cuántas cosas esperan ahí (0: nada que mostrar). */
function Nav({ icon, label, count = 0, counted, tipOff, onClick, children }: { icon: IconName; label: string; count?: number; counted?: string; tipOff: boolean; onClick: () => void; children?: ReactNode }) {
  return (
    <Tooltip text={label} side="right" disabled={tipOff}>
      <button type="button" className="nav-btn" onClick={onClick}>
        <span className="nav-btn__icon">
          <Icon name={icon} size={18} />
          {children}
          {count > 0 && <span className="nav-btn__badge" aria-hidden="true" />}
        </span>
        <span className="nav-btn__label">{label}</span>
        {count > 0 && (
          <span className="nav-btn__count" aria-label={`${count} ${counted}`}>
            {count > 99 ? "99+" : count}
          </span>
        )}
      </button>
    </Tooltip>
  );
}

export function Sidebar({
  session,
  collapsed,
  mobileOpen,
  conversations,
  activeId,
  working,
  unseen,
  connectorsState,
  onToggle,
  onNew,
  onOpen,
  onRename,
  onDelete,
  onConnectors,
  onNotices,
  noticesCount,
  onMemory,
  onUso,
  onAzure,
  onMessages,
  messagesCount,
  onAutomations,
  automationsCount,
  onHours,
  onReview,
  onOnboarding,
  onDeleteData,
  onDataStatus,
  onPeople,
  onAi,
  onPassword,
  onLogout,
  onLogoutAll,
  onCloseMobile,
}: {
  session: SessionInfo;
  collapsed: boolean;
  mobileOpen: boolean;
  conversations: ConversationSummary[];
  activeId: string | null;
  /** Chats con un turno en curso y chats que terminaron mientras la persona miraba otro. */
  working: ReadonlySet<string>;
  unseen: ReadonlySet<string>;
  connectorsState: ConnectorState | "busy";
  onToggle: () => void;
  onNew: () => void;
  onOpen: (id: string) => void;
  onRename: (id: string, t: string) => void;
  onDelete: (id: string) => void;
  onConnectors: () => void;
  onNotices: () => void;
  /** Avisos sin leer y días por registrar. */
  noticesCount: number;
  onMemory: () => void;
  onUso: () => void;
  onAzure: () => void;
  /** Mensajes (solo en el servidor del área: en el equipo de una persona no hay con quién hablar). */
  onMessages: () => void;
  messagesCount: number;
  onAutomations: () => void;
  /** Ejecuciones que esperan permiso. */
  automationsCount: number;
  onHours: () => void;
  /** Revisión Azure del equipo (líder y admin). */
  onReview: () => void;
  onOnboarding: () => void;
  onDeleteData: () => Promise<void>;
  /** Escrituras inciertas sin conciliar: mientras haya, no se puede borrar (el servidor responde 409). */
  onDataStatus: () => Promise<{ uncertain: number }>;
  onPeople: () => void;
  /** Inteligencia artificial (solo admin): proveedores, modelos, saldo y consumo. */
  onAi?: () => void;
  onPassword: () => void;
  onLogout: () => void;
  onLogoutAll: () => void;
  onCloseMobile: () => void;
}) {
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState(false);
  const userBtn = useRef<HTMLButtonElement>(null);
  const confirm = useConfirm();
  const toast = useToast();
  // Con la barra contraída los nombres no se ven: el tooltip los muestra. Expandida, sobran.
  const tipOff = !collapsed || mobileOpen;

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? conversations.filter((c) => c.title.toLowerCase().includes(q)) : conversations;
    const out = new Map<string, ConversationSummary[]>();
    for (const c of list) {
      const g = groupOf(c.updatedAt);
      out.set(g, [...(out.get(g) ?? []), c]);
    }
    return [...out.entries()];
  }, [conversations, query]);

  const name = session.user.name || "Tu cuenta";
  const initials = session.user.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0].toUpperCase())
    .join("");

  const admin = isAdmin(session.user);
  const multi = session.tenancy === "multi";
  const items: MenuItem[] = [
    { id: "mem", label: "Memoria", icon: "memory", onSelect: onMemory },
    { id: "uso", label: "Uso del asistente", icon: "shield", onSelect: onUso },
    ...(canManagePeople(session.user, session.tenancy) ? ([{ id: "people", label: "Personas", icon: "account", onSelect: onPeople }] as MenuItem[]) : []),
    ...(admin && onAi ? ([{ id: "ai", label: "Inteligencia artificial", icon: "sliders", onSelect: onAi }] as MenuItem[]) : []),
    { id: "conn", label: "Conectores", icon: "plug", onSelect: onConnectors },
    { id: "onb", label: "Configuración inicial", icon: "steps", onSelect: onOnboarding },
    { id: "sep1", separator: true },
    {
      id: "data",
      label: "Borrar mis datos",
      icon: "trash",
      danger: true,
      onSelect: async () => {
        let uncertain: number;
        try {
          uncertain = (await onDataStatus()).uncertain;
        } catch (e) {
          toast("error", (e as Error).message);
          return;
        }
        if (uncertain) {
          // Incertidumbre = parar: se explica el motivo y el paso; el botón de borrar queda inactivo.
          await confirm({ title: "Borrar mis datos", message: MSG.deleteUncertain(uncertain), confirmLabel: "Borrar todo", tone: "danger", blocked: true });
          return;
        }
        const ok = await confirm({
          title: "Borrar mis datos",
          message: multi
            ? "Se borran tus conversaciones, tus adjuntos, lo que Linky recuerda de ti y tu espacio en este servidor (conexiones, previews y adjuntos de reuniones): tendrás que volver a conectar Azure, Google y Ripor. Lo registrado en Azure y Ripor no cambia. No se puede deshacer."
            : "Se borran tus conversaciones, tus adjuntos, lo que Linky recuerda de ti y los archivos temporales de la web. Tus conexiones y lo registrado en Azure y Ripor no cambian. No se puede deshacer.",
          confirmLabel: "Borrar todo",
          tone: "danger",
        });
        if (ok) await onDeleteData();
      },
    },
    { id: "sep-tema", separator: true },
    ...THEMES.map((t): MenuItem => ({ id: `tema-${t.id}`, label: `Tema: ${t.label}`, icon: "eye", checked: currentTheme() === t.id, onSelect: () => setTheme(t.id) })),
    ...(multi
      ? ([
          { id: "sep2", separator: true },
          { id: "pwd", label: "Cambiar contraseña", icon: "lock", onSelect: onPassword },
          { id: "out", label: "Cerrar sesión", icon: "logout", onSelect: onLogout },
          {
            id: "outall",
            label: "Cerrar sesión en todos los equipos",
            icon: "logout",
            onSelect: async () => {
              const ok = await confirm({ title: "Cerrar todas las sesiones", message: "Se cierra tu sesión aquí y en cualquier otro equipo o navegador donde hayas entrado.", confirmLabel: "Cerrar todas" });
              if (ok) onLogoutAll();
            },
          },
        ] as MenuItem[])
      : []),
  ];

  return (
    <>
      <div className={`sidebar-scrim ${mobileOpen ? "is-open" : ""}`} onClick={onCloseMobile} aria-hidden="true" />
      <aside className={`sidebar ${collapsed ? "is-collapsed" : ""} ${mobileOpen ? "is-mobile-open" : ""}`} aria-label="Barra lateral">
        <div className="sidebar__top">
          <Tooltip text="Expandir" side="right" disabled={!collapsed || mobileOpen}>
            <button type="button" className="brand-btn" onClick={collapsed ? onToggle : onNew} aria-label={collapsed ? "Expandir barra lateral" : "Linky"}>
              <span className="brand-btn__iso">
                <Isotype size={30} />
              </span>
              <span className="brand-btn__expand" aria-hidden="true">
                <Icon name="sidebar" size={18} />
              </span>
              <span className="brand-btn__word">
                <Logotype size={20} />
              </span>
            </button>
          </Tooltip>
          <IconButton icon="sidebar" label="Contraer barra lateral" side="bottom" onClick={onToggle} className="sidebar__toggle" tabIndex={collapsed ? -1 : 0} />
        </div>

        <nav className="sidebar__section">
          <Tooltip text="Nueva conversación" side="right" disabled={tipOff}>
            <button type="button" className="nav-btn nav-btn--primary" onClick={onNew}>
              <span className="nav-btn__icon">
                <Icon name="plus" size={18} />
              </span>
              <span className="nav-btn__label">Nueva conversación</span>
              <kbd className="nav-btn__kbd">Ctrl K</kbd>
            </button>
          </Tooltip>
          <Nav icon="boards" label="Azure" tipOff={tipOff} onClick={onAzure} />
          {multi && <Nav icon="people" label="Mensajes" count={messagesCount} counted="sin leer" tipOff={tipOff} onClick={onMessages} />}
          <Nav icon="bolt" label="Automatizaciones" count={automationsCount} counted="por permitir" tipOff={tipOff} onClick={onAutomations} />
          <Nav icon="clock" label="Informe de horas" tipOff={tipOff} onClick={onHours} />
          {roleCan(session.user.role).teamView && <Nav icon="check" label="Revisión Azure" tipOff={tipOff} onClick={onReview} />}
          <Nav icon="bell" label="Avisos" count={noticesCount} counted="pendientes" tipOff={tipOff} onClick={onNotices} />
          <Nav icon="plug" label="Conectores" tipOff={tipOff} onClick={onConnectors}>
            <StatusDot state={connectorsState} />
          </Nav>
        </nav>

        <div className="sidebar__list" aria-hidden={collapsed && !mobileOpen}>
          {conversations.length > 6 && (
            <label className="search">
              <Icon name="search" size={15} />
              <input type="search" placeholder="Buscar conversaciones" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Buscar conversaciones" />
            </label>
          )}
          {groups.map(([g, list]) => (
            <section key={g} className="conv-group">
              <h3 className="conv-group__title">{g}</h3>
              {list.map((c) => (
                <Row key={c.id} c={c} active={c.id === activeId} working={working.has(c.id)} unseen={unseen.has(c.id)} onOpen={() => onOpen(c.id)} onRename={(t) => onRename(c.id, t)} onDelete={() => onDelete(c.id)} />
              ))}
            </section>
          ))}
          {!conversations.length && <EmptyState compact size={44} title="Aún no hay conversaciones" text="Empieza con Nueva conversación o con una sugerencia del chat; aquí quedarán para retomarlas." />}
          {!!conversations.length && !groups.length && <EmptyState compact live size={44} title="Ninguna conversación coincide" text={`No hay títulos con «${query.trim()}». Prueba con otra palabra.`} />}
        </div>

        <div className="sidebar__bottom">
          <Tooltip text={name} side="right" disabled={tipOff || menu}>
            <button ref={userBtn} type="button" className={`user-btn ${menu ? "is-open" : ""}`} onClick={() => setMenu((m) => !m)} aria-haspopup="menu" aria-expanded={menu}>
              <span className="user-btn__avatar">{initials || <Icon name="account" size={16} />}</span>
              <span className="user-btn__meta">
                <span className="user-btn__name">{name}</span>
                <span className="user-btn__sub">
                  <Icon name="lock" size={11} /> Datos cifrados
                </span>
              </span>
              <Icon name="more" size={16} className="user-btn__more" />
            </button>
          </Tooltip>
          <Menu
            anchor={userBtn}
            open={menu}
            onClose={() => setMenu(false)}
            items={items}
            side={collapsed && !mobileOpen ? "right" : "top"}
            align="start"
            header={
              <>
                <span className="menu__title">{name}</span>
                <span className="menu__subtitle">{multi ? `${session.user.email ?? ""} · ${ROLE_LABEL[session.user.role]}` : "Tus datos se guardan cifrados en este equipo."}</span>
              </>
            }
          />
        </div>
      </aside>
    </>
  );
}
