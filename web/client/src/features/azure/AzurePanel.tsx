/**
 * Azure: cualquier proyecto de las organizaciones de la persona, con sus HU y Tasks por sprint o completo, y todo lo que se puede hacer con ellas sin salir de Linky. Cada quien ve lo suyo;
 * un líder, también lo de su equipo, y un admin, todo. Estado, persona, día y horas se cambian en el sitio: lo de rutina
 * se aplica de una vez (y se puede deshacer) y lo demás muestra antes cómo quedaría. Qué es rutina lo decide el servidor.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import type { AzureApplied, AzureBoard, AzurePlace, AzureProjects, AzureProposal, AzureRow, SessionInfo } from "../../../../shared/protocol";
import { asksLeader, roleCan } from "../../../../shared/roles";
import type { AutomationDraft, WorkPhase } from "../../../../shared/work";
import { api } from "../../api";
import { EmptyState } from "../../ui/brand";
import { Menu, type MenuItem } from "../../ui/floating";
import { Icon } from "../../ui/icons";
import { Button, IconButton, Overlay, Spinner, useToast } from "../../ui/primitives";
import { Avatar, Dropdown } from "../../ui/select";
import { askAbout, Detail } from "./Detail";
import { ActionForm, Proposal, Result, type FormKind } from "./Forms";
import { Card, DRAG, ItemRow, type Edit } from "./Items";
import { HuActivate, useHuPermission } from "./HuPermission";
import { Projects } from "./Projects";
import {
  ALL_PLACES,
  dayName,
  GROUPS,
  isLate,
  isMe,
  isOpen,
  isTask,
  matchesState,
  matchesWho,
  NO_FILTERS,
  num,
  PHASE,
  phaseOptions,
  placeKey,
  placeOf,
  PHASES,
  plain,
  progress,
  readPrefs,
  savePrefs,
  short,
  sorter,
  SORTS,
  sprintOptions,
  WHOLE,
  type Action,
  type GroupBy,
  type Hu,
  type Prefs,
} from "./lib";

export type AzureMessage = { solicitud: boolean; items: number[]; texto?: string; /** Correo de a quién (vacío: a su líder). */ para?: string };
type Props = {
  open: boolean;
  onClose: () => void;
  session: SessionInfo;
  /** Abre el chat con el asistente con ese pedido. */
  onAsk: (text: string) => void;
  onSchedule: (draft: Partial<AutomationDraft>) => void;
  onMessage: (m: AzureMessage) => void;
};

/** Lo último leído de cada sprint: al abrir se ve al instante mientras llega lo nuevo. */
const seen = new Map<string, { board: AzureBoard; at: number; place: string }>();
const seenProjects = new Map<string, AzureProjects>();
const UNDO_MS = 8_000;

const ago = (at: number) => {
  const min = Math.round((Date.now() - at) / 60_000);
  return min < 1 ? "recién leído" : `leído hace ${min} min`;
};

/** Lo que Linky hace con el sprint completo. */
const sprintAsks = (sprint: string, team: boolean) => [
  { id: "resumen", label: "Resumir el sprint", detail: "Avance, horas, riesgos y lo que sigue.", prompt: `Resume cómo va ${sprint}: avance, horas, lo atrasado, los riesgos y qué conviene hacer ahora.` },
  { id: "dia", label: "Organizar mis Tasks por día", detail: "Con la jornada y lo que falta del sprint.", prompt: `Propón cómo repartir mis Tasks pendientes de ${sprint} por día, según mi jornada, y prepárame los cambios para aprobarlos.` },
  { id: "atraso", label: "Resolver lo atrasado", detail: "Qué mover, entregar o pedir.", prompt: `Revisa lo que tengo atrasado en ${sprint} y dime qué conviene entregar, mover o pedir.` },
  { id: "reglas", label: "Revisar las reglas del área", detail: "Qué incumple y cómo se arregla.", prompt: `Revisa si ${sprint} cumple las reglas del área y propón el arreglo de lo que falte.` },
  ...(team ? [{ id: "equipo", label: "Ver cómo va mi equipo", detail: "Carga y pendientes de cada persona.", prompt: `¿Cómo va mi equipo en ${sprint}? Carga de cada persona, lo atrasado y a quién le falta trabajo asignado.` }] : []),
];

/** Cómo queda la fila con un cambio, mientras Azure lo confirma. */
function patchOf(e: Edit, board: AzureBoard): Partial<AzureRow> {
  const who = e.persona === undefined ? {} : e.persona === "yo" ? { persona: board.yo.nombre, correo: board.yo.correo ?? undefined } : e.persona === "nadie" ? { persona: "Sin asignar", correo: undefined } : { persona: board.personas.find((p) => p.correo === e.persona)?.nombre ?? e.persona, correo: e.persona };
  return {
    ...who,
    ...(e.estado ? { fase: e.estado, estado: PHASE[e.estado] } : {}),
    ...(e.dia ? { entrega: e.dia } : {}),
    ...(e.hechas !== undefined ? { hechas: e.hechas } : {}),
    ...(e.estimado !== undefined ? { estimado: e.estimado } : {}),
  };
}

/** Qué se dice al quedar aplicado y cómo se deshace (solo lo que vuelve atrás con otro cambio simple). */
function outcomeOf(row: AzureRow, e: Edit, board: AzureBoard): { text: string; undo?: Edit } {
  const id = `#${row.id}`;
  if (e.estado) return { text: `${id} pasó a «${PHASE[e.estado]}».`, ...(row.fase !== "removido" ? { undo: { estado: row.fase } } : {}) };
  if (e.persona) {
    const now = patchOf(e, board);
    return { text: e.persona === "nadie" ? `${id} quedó sin asignar.` : `${id} quedó a nombre de ${e.persona === "yo" ? "ti" : now.persona}.`, undo: { persona: row.correo ?? "nadie" } };
  }
  if (e.dia) return { text: `${id} quedó para el ${dayName(e.dia)}.`, ...(row.entrega ? { undo: { dia: row.entrega } } : {}) };
  if (e.sprint) return { text: `${id} pasó a ${e.sprint}.` };
  return { text: `Horas de ${id} al día.` };
}

const toAction = (row: AzureRow, e: Edit): Action => ({ accion: "cambiar", ids: [row.id], ...e, ...(e.estado === "cerrado" && !isTask(row) ? { con_tasks: true } : {}) });

export function AzurePanel({ open, onClose, session, onAsk, onSchedule, onMessage }: Props) {
  const { user } = session;
  const hu = useHuPermission();
  const role = roleCan(user.role);
  const multi = session.tenancy === "multi";
  const [prefs, setPrefs] = useState<Prefs>(() => readPrefs(user.id, "yo"));
  const [sprint, setSprint] = useState("");
  const all = prefs.place === ALL_PLACES;
  const place = useMemo(() => placeOf(prefs.place), [prefs.place]);
  const [projects, setProjects] = useState<AzureProjects | null>(() => seenProjects.get(user.id) ?? null);
  // Lo leído lleva de qué proyecto y sprint es: nunca se muestra (ni se cambia) lo de un proyecto creyendo que es otro.
  const keyOf = useCallback((s: string) => `${user.id}:${prefs.place}:${s}`, [user.id, prefs.place]);
  const [read, setRead] = useState<{ board: AzureBoard; at: number; place: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [working, setWorking] = useState<ReadonlySet<number>>(new Set());
  const [patches, setPatches] = useState<Record<number, Partial<AzureRow>>>({});
  const [form, setForm] = useState<{ kind: FormKind; under?: number } | null>(null);
  const [proposal, setProposal] = useState<{ p: AzureProposal; row?: AzureRow; edit?: Edit; quiet: boolean } | null>(null);
  const [result, setResult] = useState<AzureApplied | null>(null);
  const [busy, setBusy] = useState(false);
  const [huLock, setHuLock] = useState(false);
  const [detail, setDetail] = useState<AzureRow | null>(null);
  const [stamp, setStamp] = useState(0);
  const [undo, setUndo] = useState<{ text: string; row: AzureRow; edit?: Edit } | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [menu, setMenu] = useState<"sprint" | "elegidos" | null>(null);
  const sprintMenu = useRef<HTMLButtonElement>(null);
  const pickedMenu = useRef<HTMLButtonElement>(null);
  const turn = useRef(0);
  const toast = useToast();

  const set = useCallback(
    (patch: Partial<Prefs>) =>
      setPrefs((p) => {
        const next = { ...p, ...patch };
        savePrefs(user.id, next);
        return next;
      }),
    [user.id],
  );

  const load = useCallback(async () => {
    const mine = ++turn.current;
    setLoading(true);
    setError(null);
    try {
      if (all) {
        const p = await api.azureProjects();
        seenProjects.set(user.id, p);
        if (mine === turn.current) setProjects(p);
        return;
      }
      const board = await api.azureBoard(sprint, place);
      const fresh = { board, at: Date.now(), place: prefs.place };
      seen.set(keyOf(sprint), fresh);
      if (mine !== turn.current) return;
      setRead(fresh);
      setPatches({});
    } catch (e) {
      if (mine === turn.current) setError((e as Error).message);
    } finally {
      if (mine === turn.current) setLoading(false);
    }
  }, [sprint, user.id, all, place, prefs.place, keyOf]);

  useEffect(() => {
    if (!open) return;
    setRead((r) => seen.get(keyOf(sprint)) ?? r);
    void load();
  }, [open, load, sprint, keyOf]);
  // La lista de proyectos se lee aparte: el tablero no la espera.
  useEffect(() => {
    if (!open || all) return;
    api.azureProjects().then(
      (p) => {
        seenProjects.set(user.id, p);
        setProjects(p);
      },
      () => undefined,
    );
  }, [open, all, user.id]);
  useEffect(() => {
    if (!open) return;
    setPicked(new Set());
  }, [open, sprint, prefs.place]);
  useEffect(() => {
    if (!undo) return;
    const t = window.setTimeout(() => setUndo(null), UNDO_MS);
    return () => window.clearTimeout(t);
  }, [undo]);

  const board = useMemo((): AzureBoard | null => {
    if (!read || read.place !== prefs.place) return null;
    const fix = <T extends AzureRow>(r: T): T => (patches[r.id] ? { ...r, ...patches[r.id] } : r);
    return { ...read.board, hus: read.board.hus.map((h) => ({ ...fix(h), tasks: h.tasks.map(fix) })), sueltas: read.board.sueltas.map(fix) };
  }, [read, patches, prefs.place]);

  const tasks = useMemo(() => (board ? [...board.hus.flatMap((h) => h.tasks), ...board.sueltas] : []), [board]);
  const rows = useMemo(() => (board ? [...board.hus, ...tasks] : []), [board, tasks]);
  const huTitle = useMemo(() => new Map(board?.hus.map((h) => [h.id, h.titulo])), [board]);
  const chosen = rows.filter((r) => picked.has(r.id));

  const goTo = (next: string, row?: AzureRow) => {
    setSprint("");
    setPatches({});
    setUndo(null);
    setText("");
    setError(null);
    setDetail(row ?? null);
    set({ place: next, tags: [] });
  };

  // ---------- escribir
  const mark = (ids: number[], on: boolean) =>
    setWorking((w) => {
      const next = new Set(w);
      for (const i of ids) if (on) next.add(i);
        else next.delete(i);
      return next;
    });
  const unpatch = (id?: number) => id !== undefined && setPatches(({ [id]: _, ...rest }) => rest);

  const settle = (r: AzureApplied, row?: AzureRow, e?: Edit) => {
    setStamp((n) => n + 1);
    const bad = r.resultados.find((x) => !x.ok);
    if (bad) {
      unpatch(row?.id);
      toast("error", bad.detalle);
    } else if (row && e && board) {
      const o = outcomeOf(row, e, board);
      setUndo({ text: o.text, row, edit: o.undo });
    } else toast("ok", "Listo, quedó en Azure.");
    void load();
  };

  /** Un cambio pedido en el sitio: si es de rutina se aplica de una vez; si no, se muestra antes cómo quedaría. */
  const change = async (acciones: Action[], row?: AzureRow, e?: Edit) => {
    const ids = acciones.flatMap((a) => (a.ids as number[] | undefined) ?? []);
    if (row && e && board) setPatches((p) => ({ ...p, [row.id]: { ...p[row.id], ...patchOf(e, board) } }));
    mark(ids, true);
    setUndo(null);
    try {
      const p = await api.azurePropose(acciones, place);
      if (p.bloqueos.length || (p.cambios.length && p.pide !== null)) return setProposal({ p, row, edit: e, quiet: true });
      if (!p.cambios.length) {
        unpatch(row?.id);
        return toast("info", p.avisos[0] ?? "Ya estaba así.");
      }
      settle(await api.azureApply(p.snapshot), row, e);
    } catch (err) {
      unpatch(row?.id);
      toast("error", (err as Error).message);
    } finally {
      mark(ids, false);
    }
  };
  const onEdit = (row: AzureRow, e: Edit) => void change([toAction(row, e)], row, e);

  const guard = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const propose = (acciones: Action[]) => guard(async () => setProposal({ p: await api.azurePropose(acciones, place), quiet: false }));
  const apply = () =>
    guard(async () => {
      const { p, row, edit, quiet } = proposal!;
      const r = await api.azureApply(p.snapshot);
      // Azure ya no le deja crear HU ahí: Linky quitó «Puedo crear HU» en ese proyecto y lo dice.
      if (r.permisoHuRetirado) {
        void hu.reload();
        toast("error", r.mensaje ?? "Azure ya no te deja crear HU en este proyecto: pídesela a tu líder.");
      }
      setForm(null);
      setPicked(new Set());
      if (quiet) {
        setProposal(null);
        return settle(r, row, edit);
      }
      setResult(r);
      setStamp((n) => n + 1);
      void load();
    });
  const closeDialog = () => {
    if (busy) return;
    unpatch(proposal?.row?.id);
    // Desde una propuesta se vuelve al formulario con lo escrito; desde lo demás se cierra.
    if (proposal && form && !result) return setProposal(null);
    setForm(null);
    setProposal(null);
    setResult(null);
  };

  // ---------- lo que se ve
  const who = useMemo(() => (board ? (r: AzureRow) => matchesWho(r, prefs, text, board.yo) : () => false), [board, prefs, text]);
  const match = useMemo(() => (r: AzureRow) => who(r) && matchesState(r, prefs), [who, prefs]);
  const order = useMemo(() => sorter(prefs.sort), [prefs.sort]);
  const counted = tasks.filter(who);
  const totals = progress(counted);
  const late = counted.filter((r) => isLate(r)).length;
  const narrowed = prefs.phases.length > 0 || prefs.tags.length > 0 || prefs.late || Boolean(text.trim());
  const filters = prefs.phases.length + prefs.tags.length + Number(prefs.late) + Number(prefs.group !== "hu") + Number(prefs.sort !== "id");
  const tags = useMemo(() => [...new Set(rows.flatMap((r) => r.etiquetas))].sort((a, b) => a.localeCompare(b, "es")), [rows]);

  const hus = useMemo(() => {
    if (!board) return [];
    const mine = (h: Hu) => isMe(h, board.yo) || h.tasks.some((t) => isMe(t, board.yo));
    // Lo cerrado va al final de su HU: lo que falta se ve primero.
    const closedLast = (a: AzureRow, b: AzureRow) => Number(a.fase === "cerrado") - Number(b.fase === "cerrado") || order(a, b);
    return board.hus
      .map((h) => ({ hu: h, shown: h.tasks.filter(match).sort(closedLast), own: match(h) }))
      .filter((x) => x.own || x.shown.length)
      .sort((a, b) => Number(mine(b.hu)) - Number(mine(a.hu)) || order(a.hu, b.hu));
  }, [board, match, order]);

  const groups = useMemo(() => {
    if (!board || prefs.group === "hu") return [];
    const list = (prefs.group === "dia" ? tasks : rows).filter(match).sort(order);
    const out = new Map<string, { key: string; title: string; rank: string; me?: boolean; rows: AzureRow[] }>();
    for (const r of list) {
      const me = isMe(r, board.yo);
      const g: Record<Exclude<GroupBy, "hu">, [string, string, string]> = {
        persona: [r.correo ?? r.persona, me ? "Yo" : r.persona, me ? "" : plain(r.persona)],
        estado: [r.fase, PHASE[r.fase], String(PHASES.indexOf(r.fase as WorkPhase))],
        dia: [r.entrega ?? "", r.entrega ? dayName(r.entrega) : "Sin día", r.entrega ?? "9999"],
      };
      const [k, title, rank] = g[prefs.group as Exclude<GroupBy, "hu">];
      const at = out.get(k) ?? { key: `${prefs.group}:${k}`, title, rank, me: prefs.group === "persona" && me, rows: [] };
      at.rows.push(r);
      out.set(k, at);
    }
    return [...out.values()].sort((a, b) => a.rank.localeCompare(b.rank));
  }, [board, prefs.group, tasks, rows, match, order]);

  const loose = (board?.sueltas ?? []).filter(match).sort(order);
  const anyMine = tasks.some((t) => board && isMe(t, board.yo) && isOpen(t));
  const huOpen = (h: Hu) => prefs.open[`hu:${h.id}`] ?? (narrowed || (anyMine ? h.tasks.some((t) => isOpen(t) && isMe(t, board!.yo)) : h.tasks.some(isOpen)));
  const isOpenGroup = (k: string) => prefs.open[k] ?? true;
  const foldable = prefs.group === "hu" ? hus.filter((x) => x.hu.tasks.length).map((x) => ({ key: `hu:${x.hu.id}`, open: huOpen(x.hu) })) : groups.map((g) => ({ key: g.key, open: isOpenGroup(g.key) }));
  const someOpen = foldable.some((g) => g.open);
  const fold = (key: string, value: boolean) => set({ open: { ...prefs.open, [key]: value } });
  const foldAll = () => set({ open: { ...prefs.open, ...Object.fromEntries(foldable.map((g) => [g.key, !someOpen])) } });
  const empty = Boolean(board) && (prefs.view === "tablero" ? !tasks.some(match) : prefs.group === "hu" ? !hus.length && !loose.length : !groups.length);

  const toggle = (id: number) =>
    setPicked((p) => {
      const next = new Set(p);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  // ---------- salir a otra parte de Linky
  const ask = (prompt: string) => {
    setDetail(null);
    onClose();
    onAsk(place ? `${prompt} Es en el proyecto «${place.proyecto}» de ${place.org}.` : prompt);
  };
  const schedule = (items: AzureRow[]) => {
    const estado: WorkPhase = items.every((r) => r.fase === "planeado") ? "en_curso" : "entregado";
    setDetail(null);
    onSchedule({
      nombre: `Pasar ${items.length === 1 ? `#${items[0].id}` : `${items.length} items`} a ${PHASE[estado].toLowerCase()}`,
      si: { items: items.map((r) => r.id) },
      pasos: [{ tipo: "estado", a: estado }],
    });
  };
  const message = (m: AzureMessage) => {
    setDetail(null);
    onClose();
    onMessage(m);
  };

  const ids = chosen.map((c) => c.id);
  const anyHu = chosen.some((c) => !isTask(c));
  // Lo que se mira: el proyecto elegido o el de su perfil. Ahí rige «Puedo crear HU».
  const here: AzurePlace | null = place ?? (projects?.proyectos.find((p) => p.propio) ? { org: projects.proyectos.find((p) => p.propio)!.org, proyecto: projects.proyectos.find((p) => p.propio)!.proyecto } : board ? { org: "", proyecto: board.proyecto } : null);
  const can = { ...role, createHu: hu.createsIn(here) };
  // Mensajes y automatizaciones identifican los items por su número, que solo es único dentro de la organización principal.
  const home = !place || (projects?.proyectos.find((p) => placeKey(p) === prefs.place)?.principal ?? false);
  const asks = multi && home && asksLeader(user.role);
  const dialog = form !== null || proposal !== null || result !== null;
  const live = detail ? (rows.find((r) => r.id === detail.id) ?? { ...detail, ...patches[detail.id] }) : null;
  const item = (r: AzureRow) => ({ row: r, board: board!, can, working: working.has(r.id), onEdit, onOpen: setDetail });
  const list = ids.map((i) => `#${i}`).join(", ");
  const menuOf = (a: Array<{ id: string; label: string; detail: string; prompt: string }>): MenuItem[] => a.map(({ prompt, ...x }) => ({ ...x, icon: "chat", onSelect: () => ask(prompt) }));
  const pickedAsks =
    chosen.length === 1
      ? askAbout(chosen[0])
      : [
          { id: "refinar", label: "Refinarlas", detail: "Títulos, descripciones y campos.", prompt: `Refina ${list}: revisa sus títulos, descripciones y campos, y propón la versión mejorada de cada una.` },
          { id: "falta", label: "Qué falta para entregarlas", detail: "Horas, fechas, evidencia y reglas.", prompt: `Revisa ${list} y dime qué le falta a cada una para entregarla.` },
          { id: "resumen", label: "Resumirlas", detail: "Avance, horas y riesgos.", prompt: `Resume cómo van ${list}: avance, horas, lo atrasado y lo que está en riesgo.` },
        ];

  const current = sprint || (board?.completo ? WHOLE : (board?.sprint?.name ?? ""));
  const places = [
    { value: ALL_PLACES, label: "Todos los proyectos", icon: "folder" as const },
    ...(projects?.proyectos ?? []).map((p) => ({ value: p.propio ? "" : placeKey(p), label: p.proyecto, detail: p.abiertas ? `${p.abiertas} por entregar` : p.total ? `${p.total} a tu nombre` : undefined, group: p.organizacion })),
  ];
  // Antes de leer la lista, o si ese proyecto ya no está, el que se mira sigue con su nombre.
  if (!places.some((p) => p.value === prefs.place)) places.push({ value: prefs.place, label: place?.proyecto ?? board?.proyecto ?? "Mi proyecto", detail: undefined, group: "" });
  return (
    <Overlay open={open} onClose={onClose} kind="viewer" label="Azure">
      <div className="sheet az">
        <header className="sheet__head az-head">
          <div>
            <h2>Azure</h2>
            <p className="sheet__sub">
              {board ? (
                <>
                  <Avatar name={board.yo.nombre || (board.yo.correo ?? "")} me size="sm" />
                  <strong>{board.yo.nombre}</strong>
                  {board.yo.correo && <span className="az-head__mail">{board.yo.correo}</span>}
                  <span className="az-head__at">· {loading ? "leyendo Azure" : ago(read!.at)}</span>
                </>
              ) : (
                all && projects ? `${projects.proyectos.length} proyectos · ${projects.pendientes.length} por entregar` : "Tus HU y Tasks"
              )}
            </p>
          </div>
          <div className="sheet__actions">
            <button ref={sprintMenu} type="button" className="btn btn--secondary btn--sm" disabled={!board} aria-haspopup="menu" aria-expanded={menu === "sprint"} onClick={() => setMenu(menu === "sprint" ? null : "sprint")}>
              <Icon name="chat" size={15} />
              <span>Pedirle a Linky</span>
            </button>
            <IconButton icon="refresh" label="Leer de nuevo" side="bottom" className={loading ? "is-spinning" : ""} onClick={() => void load()} disabled={loading} />
            <IconButton icon="x" label="Cerrar" side="bottom" onClick={onClose} />
          </div>
        </header>
        <Menu anchor={sprintMenu} open={menu === "sprint"} onClose={() => setMenu(null)} side="bottom" align="end" items={menuOf(sprintAsks(board?.sprint?.name ?? `todo el proyecto ${board?.proyecto ?? ""}`, can.teamView && multi))} />

        {(all || !board) && (
          <div className="az-bar">
            <div className="az-bar__main">
              <Dropdown look="chip" className="az-place" label="Proyecto" value={prefs.place} onChange={goTo} options={places} />
            </div>
          </div>
        )}
        {board && !all && (
          <div className="az-bar">
            <div className="az-bar__main">
              <Dropdown look="chip" className="az-place" label="Proyecto" value={prefs.place} onChange={goTo} options={places} />
              <Dropdown look="chip" className="az-sprint" label="Sprint" value={current} onChange={setSprint} options={[{ value: WHOLE, label: "Todo el proyecto", detail: "Sin acotar a un sprint" }, ...sprintOptions(board)]} placeholder="Elegir sprint" />
              {board.sprint && (
                <span className="muted small az-bar__dates">
                  {short(board.sprint.start)} a {short(board.sprint.finish)}
                </span>
              )}
              {board.completo && !sprint && <span className="muted small az-bar__dates">Sin un sprint en curso</span>}
              {board.recortado && <span className="muted small az-bar__dates">Lo más reciente: elige un sprint para verlo completo</span>}
              <span className="az-space" />
              <div className="az-views" role="group" aria-label="Vista">
                {(["lista", "tablero"] as const).map((v) => (
                  <button key={v} type="button" aria-pressed={prefs.view === v} onClick={() => set({ view: v })}>
                    <Icon name={v === "lista" ? "rows" : "columns"} size={15} /> {v === "lista" ? "Lista" : "Tablero"}
                  </button>
                ))}
              </div>
              {can.createHu ? (
                <Button size="sm" icon="plus" onClick={() => setForm({ kind: "hu" })}>
                  HU
                </Button>
              ) : (
                hu.view && (
                  <Button size="sm" icon="lock" aria-expanded={huLock} onClick={() => setHuLock((o) => !o)} title="Las HU de este proyecto las crea tu líder: ver cómo activarlo">
                    HU
                  </Button>
                )
              )}
              <Button size="sm" icon="plus" onClick={() => setForm({ kind: "task" })} disabled={!board.hus.length}>
                Task
              </Button>
              {can.teamWrites && (
                <Button size="sm" icon="calendar" onClick={() => setForm({ kind: "sprint" })}>
                  Sprints
                </Button>
              )}
            </div>
            {huLock && !can.createHu && (
              <div className="notice hu-lock" role="region" aria-label="Crear una HU">
                <Icon name="lock" size={16} />
                <div>
                  <p>
                    Las HU de «{here?.proyecto ?? board.proyecto}» las crea tu líder. Si en Azure sí puedes crearlas, actívalo: Linky lo comprueba con tu token sin crear nada.
                  </p>
                  <HuActivate place={here} compact onAskLeader={asks ? () => message({ solicitud: true, items: [], texto: `Necesito una HU nueva en «${here?.proyecto ?? board.proyecto}».` }) : undefined} onDone={(r) => r.estado === "activo" && setHuLock(false)} />
                </div>
                <IconButton icon="x" size="sm" label="Cerrar" onClick={() => setHuLock(false)} />
              </div>
            )}

            <div className="az-sum" role="group" aria-label="Resumen de las Tasks">
              {PHASES.map((p) => {
                const on = prefs.phases.includes(p);
                return (
                  <button key={p} type="button" aria-pressed={on} onClick={() => set({ phases: on ? prefs.phases.filter((x) => x !== p) : [...prefs.phases, p] })}>
                    <span>
                      <span className={`opt__dot opt__dot--${p}`} /> {PHASE[p]}
                    </span>
                    <strong>{counted.filter((r) => r.fase === p).length}</strong>
                  </button>
                );
              })}
              <button type="button" className={late ? "is-late" : ""} aria-pressed={prefs.late} onClick={() => set({ late: !prefs.late })}>
                <span>
                  <Icon name="alert" size={12} /> Atrasadas
                </span>
                <strong>{late}</strong>
              </button>
              <div className="az-sum__hours">
                <span>Horas completadas</span>
                <strong>
                  {num(totals.hours)} <small>de {num(totals.planned)} h</small>
                </strong>
                <progress max={totals.planned || 1} value={Math.min(totals.hours, totals.planned || 1)} aria-label="Horas completadas de las estimadas" />
              </div>
            </div>

            <div className={`az-filters ${filtersOpen ? "is-open" : ""}`}>
              <Dropdown
                look="chip"
                label="Persona"
                value={prefs.person}
                onChange={(person) => set({ person })}
                options={[
                  { value: "yo", label: "Yo", detail: board.yo.correo ?? undefined, avatar: board.yo.nombre },
                  { value: "", label: can.teamView ? "Todas las personas" : "Todo", icon: "people" },
                  ...(can.teamView ? board.personas.filter((p) => !isMe({ persona: p.nombre, correo: p.correo }, board.yo)).map((p) => ({ value: p.correo ?? p.nombre, label: p.nombre, detail: `${p.abiertas} por entregar`, avatar: p.correo ? p.nombre : "" })) : []),
                ]}
              />
              <label className="az-search">
                <Icon name="search" size={14} />
                <input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Título, número, etiqueta" aria-label="Buscar HU y Tasks" />
              </label>
              <button type="button" className="dd dd--chip az-more" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>
                <Icon name="sliders" size={14} /> Filtros{filters ? ` (${filters})` : ""}
              </button>
              <div className="az-filters__rest">
                <Dropdown look="chip" label="Estados" multiple value={prefs.phases} onChange={(phases) => set({ phases })} options={phaseOptions(true)} placeholder="Estado" />
                {tags.length > 0 && <Dropdown look="chip" label="Etiquetas" multiple value={prefs.tags} onChange={(t) => set({ tags: t })} options={tags.map((t) => ({ value: t, label: t }))} placeholder="Etiqueta" />}
                {prefs.view === "lista" && <Dropdown look="chip" label="Agrupar" value={prefs.group} onChange={(group) => set({ group })} options={GROUPS} />}
                <Dropdown look="chip" label="Ordenar" value={prefs.sort} onChange={(sort) => set({ sort })} options={SORTS} />
                {narrowed && (
                  <button
                    type="button"
                    className="az-link"
                    onClick={() => {
                      set(NO_FILTERS);
                      setText("");
                    }}
                  >
                    Limpiar
                  </button>
                )}
                {prefs.view === "lista" && foldable.length > 1 && (
                  <button type="button" className="az-link az-link--end" onClick={foldAll}>
                    {someOpen ? "Plegar todo" : "Desplegar todo"}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        <div className={`sheet__body az-body ${prefs.view === "tablero" ? "is-board" : ""}`} aria-busy={loading}>
          {error && (board || (all && projects)) && (
            <p className="hours-note hours-note--warn">
              <Icon name="alert" size={14} /> {error} Esto es lo último que se leyó.
            </p>
          )}
          {all && projects ? (
            <Projects data={projects} onOpen={goTo} />
          ) : all || !board ? (
            error ? (
              <EmptyState compact size={44} title="No se pudo leer Azure" text={error} action={<Button onClick={() => void load()}>Intentar de nuevo</Button>} />
            ) : (
              <div className="center pad">
                <Spinner size={20} />
                <span className="muted small">{all ? "Leyendo tus proyectos." : "Leyendo el proyecto en Azure."}</span>
              </div>
            )
          ) : empty ? (
            <EmptyState
              compact
              size={44}
              title={narrowed ? "Nada coincide con los filtros" : prefs.person === "yo" ? `No tienes HU ni Tasks en este ${board.completo ? "proyecto" : "sprint"}` : `No hay HU ni Tasks en este ${board.completo ? "proyecto" : "sprint"}`}
              action={
                narrowed || prefs.person ? (
                  <Button
                    size="sm"
                    onClick={() => {
                      set({ ...NO_FILTERS, person: "" });
                      setText("");
                    }}
                  >
                    Ver lo de todas las personas
                  </Button>
                ) : undefined
              }
            />
          ) : prefs.view === "tablero" ? (
            <div className="az-board">
              {PHASES.filter((p) => !prefs.phases.length || prefs.phases.includes(p)).map((p) => (
                <Column key={p} phase={p} rows={tasks.filter((t) => t.fase === p && match(t)).sort(order)} drop={p !== "cerrado" || can.close} onDrop={(id) => { const r = tasks.find((t) => t.id === id); if (r && r.fase !== p) onEdit(r, { estado: p }); }}>
                  {(r) => <Card key={r.id} {...item(r)} hu={r.hu ? huTitle.get(r.hu) : undefined} />}
                </Column>
              ))}
            </div>
          ) : prefs.group === "hu" ? (
            <>
              {hus.map(({ hu, shown }) => (
                <HuGroup key={hu.id} hu={hu} shown={shown} open={huOpen(hu)} onFold={(v) => fold(`hu:${hu.id}`, v)} onAll={prefs.person || narrowed ? () => { set({ ...NO_FILTERS, person: "", open: { ...prefs.open, [`hu:${hu.id}`]: true } }); setText(""); } : undefined}>
                  <ItemRow {...item(hu)} locked={hu.ajena} checked={picked.has(hu.id)} onPick={() => toggle(hu.id)} />
                  {shown.map((t) => (
                    <ItemRow key={t.id} {...item(t)} checked={picked.has(t.id)} onPick={() => toggle(t.id)} />
                  ))}
                </HuGroup>
              ))}
              {loose.length > 0 && (
                <section className="az-hu" aria-label="Tasks de otra HU">
                  <p className="az-group__note">{board.completo ? "Sin una HU" : "Su HU no está en este sprint"}</p>
                  {loose.map((t) => (
                    <ItemRow key={t.id} {...item(t)} checked={picked.has(t.id)} onPick={() => toggle(t.id)} />
                  ))}
                </section>
              )}
            </>
          ) : (
            groups.map((g) => {
              const on = isOpenGroup(g.key);
              const p = progress(g.rows.filter(isTask));
              return (
                <section key={g.key} className="az-hu" aria-label={g.title}>
                  <button type="button" className="az-group" aria-expanded={on} onClick={() => fold(g.key, !on)}>
                    <Icon name="chevronRight" size={15} className="az-chevron" />
                    {prefs.group === "persona" && <Avatar name={g.me ? board.yo.nombre : g.title === "Sin asignar" ? "" : g.title} me={g.me} />}
                    {prefs.group === "estado" && <span className={`opt__dot opt__dot--${g.rows[0].fase}`} />}
                    <strong>{g.title}</strong>
                    <span className="muted small">
                      {g.rows.length} item{g.rows.length === 1 ? "" : "s"} · {num(p.hours)} de {num(p.planned)} h
                    </span>
                  </button>
                  {on && g.rows.map((r) => <ItemRow key={r.id} {...item(r)} locked={(r as Hu).ajena} hu={r.hu ? huTitle.get(r.hu) : undefined} checked={picked.has(r.id)} onPick={() => toggle(r.id)} />)}
                </section>
              );
            })
          )}
        </div>

        {undo && (
          <div className="az-undo" role="status">
            <Icon name="check" size={15} />
            <span>{undo.text}</span>
            {undo.edit && (
              <button
                type="button"
                onClick={() => {
                  const { row, edit } = undo;
                  setUndo(null);
                  void change([toAction(row, edit!)], rows.find((r) => r.id === row.id) ?? row, edit);
                }}
              >
                Deshacer
              </button>
            )}
            <IconButton icon="x" size="sm" label="Ocultar" tooltip={false} onClick={() => setUndo(null)} />
          </div>
        )}

        {chosen.length > 0 && board && (
          <div className="az-actions" role="toolbar" aria-label="Acciones sobre lo elegido">
            <strong className="small">
              {chosen.length} elegido{chosen.length === 1 ? "" : "s"}
            </strong>
            <Dropdown look="chip" label="Cambiar estado" value={"" as WorkPhase} onChange={(estado) => void propose([{ accion: "cambiar", ids, estado, ...(estado === "cerrado" && anyHu ? { con_tasks: true } : {}) }])} options={phaseOptions(can.close)} placeholder="Estado" disabled={busy} />
            <Button size="sm" icon="arrowRight" onClick={() => setForm({ kind: "mover" })}>
              Mover
            </Button>
            {can.teamWrites && (
              <Button size="sm" icon="account" onClick={() => setForm({ kind: "asignar" })}>
                Asignar
              </Button>
            )}
            <Button size="sm" icon="tag" onClick={() => setForm({ kind: "etiquetar" })}>
              Etiquetar
            </Button>
            {(can.createHu || !anyHu) && (
              <Button size="sm" icon="copy" onClick={() => setForm({ kind: "clonar" })}>
                Clonar
              </Button>
            )}
            {chosen.length === 1 && (
              <Button size="sm" icon="pencil" onClick={() => setForm({ kind: "editar" })}>
                Editar
              </Button>
            )}
            {home && (
              <Button size="sm" icon="clock" onClick={() => schedule(chosen)}>
                Programar
              </Button>
            )}
            {asks && (
              <Button size="sm" icon="send" onClick={() => message({ solicitud: true, items: ids })}>
                Pedir a mi líder
              </Button>
            )}
            <button ref={pickedMenu} type="button" className="btn btn--primary btn--sm" aria-haspopup="menu" aria-expanded={menu === "elegidos"} onClick={() => setMenu(menu === "elegidos" ? null : "elegidos")}>
              <Icon name="chat" size={15} />
              <span>Con Linky</span>
            </button>
            <Menu anchor={pickedMenu} open={menu === "elegidos"} onClose={() => setMenu(null)} side="top" align="end" items={menuOf(pickedAsks)} />
            {busy && <Spinner size={14} />}
            <IconButton icon="x" size="sm" label="Quitar selección" onClick={() => setPicked(new Set())} />
          </div>
        )}
      </div>

      <Overlay open={Boolean(detail)} onClose={() => setDetail(null)} kind="sheet" label={detail ? `Detalle de #${detail.id}` : "Detalle"}>
        {live && board && (
          <Detail
            row={live}
            board={board}
            place={place}
            can={can}
            working={working.has(live.id)}
            locked={Boolean((live as Hu).ajena)}
            stamp={stamp}
            onEdit={onEdit}
            onChange={(a) => void change(a)}
            onOpen={setDetail}
            onNewTask={(under) => setForm({ kind: "task", under })}
            onAsk={ask}
            onSchedule={home ? (r) => schedule([r]) : undefined}
            onMessage={multi && home ? (r) => message({ solicitud: false, items: [r.id], para: r.correo }) : undefined}
            onClose={() => setDetail(null)}
          />
        )}
      </Overlay>
      <Overlay open={dialog} onClose={closeDialog} label="Cambios en Azure">
        {result && <Result result={result} onClose={closeDialog} />}
        {!result && proposal && <Proposal proposal={proposal.p} busy={busy} onApply={() => void apply()} onClose={closeDialog} />}
        {form && board && (
          <div hidden={Boolean(proposal || result)}>
            <ActionForm key={`${form.kind}:${form.under ?? ""}`} kind={form.kind} under={form.under} board={board} picked={["hu", "sprint"].includes(form.kind) || form.under ? [] : chosen} can={can} busy={busy} onSubmit={(a) => void propose(a)} onClose={closeDialog} />
          </div>
        )}
      </Overlay>
    </Overlay>
  );
}

/** Una HU con sus Tasks: se pliega con la flecha y muestra cuánto lleva aunque esté plegada. */
function HuGroup({ hu, shown, open, onFold, onAll, children }: { hu: Hu; shown: AzureRow[]; open: boolean; onFold: (open: boolean) => void; onAll?: () => void; children: [ReactNode, ReactNode] }) {
  const p = progress(hu.tasks);
  const late = hu.tasks.filter((t) => isLate(t)).length;
  const hidden = hu.tasks.length - shown.length;
  return (
    <section className={`az-hu ${open ? "is-open" : ""}`} aria-label={`HU ${hu.id}`}>
      <div className="az-hu__head">
        <button type="button" className="az-fold" aria-expanded={open} aria-label={`${open ? "Plegar" : "Desplegar"} HU ${hu.id}`} disabled={!hu.tasks.length} onClick={() => onFold(!open)}>
          <Icon name="chevronRight" size={16} className="az-chevron" />
        </button>
        {children[0]}
      </div>
      {p.total > 0 && (
        <div className="az-prog">
          <progress max={p.total} value={p.done} aria-label={`Tasks entregadas de la HU ${hu.id}`} />
          <span>
            {p.done} de {p.total} entregadas · {num(p.hours)} de {num(p.planned)} h
            {late > 0 && (
              <span className="az-prog__late">
                {" "}
                · {late} atrasada{late === 1 ? "" : "s"}
              </span>
            )}
          </span>
        </div>
      )}
      {open && children[1]}
      {open && hidden > 0 && onAll && (
        <button type="button" className="az-link az-hidden" onClick={onAll}>
          {hidden} Task{hidden === 1 ? "" : "s"} más fuera del filtro
        </button>
      )}
    </section>
  );
}

/** Columna del tablero: se suelta una tarjeta para cambiarle el estado (o se cambia desde su lista, sin arrastrar). */
function Column({ phase, rows, drop, onDrop, children }: { phase: WorkPhase; rows: AzureRow[]; drop: boolean; onDrop: (id: number) => void; children: (r: AzureRow) => ReactNode }) {
  const [over, setOver] = useState(false);
  const p = progress(rows);
  const accepts = (e: DragEvent) => drop && e.dataTransfer.types.includes(DRAG);
  return (
    <section
      className={`az-col ${over ? "is-over" : ""}`}
      aria-label={PHASE[phase]}
      onDragOver={(e) => {
        if (!accepts(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        if (!over) setOver(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false)}
      onDrop={(e) => {
        if (!accepts(e)) return;
        e.preventDefault();
        setOver(false);
        onDrop(Number(e.dataTransfer.getData(DRAG)));
      }}
    >
      <header>
        <span className={`opt__dot opt__dot--${phase}`} />
        <strong>{PHASE[phase]}</strong>
        <span className="muted small">
          {rows.length} · {num(p.planned)} h
        </span>
      </header>
      <div className="az-col__items">
        {rows.map(children)}
        {!rows.length && <p className="muted small">Sin Tasks</p>}
      </div>
    </section>
  );
}
