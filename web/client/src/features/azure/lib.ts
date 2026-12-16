/** Lo común del panel de Azure: fechas, estados, quién es «yo», filtros, orden y lo que se recuerda en este equipo. */
import type { AzureBoard, AzurePlace, AzureRow } from "../../../../shared/protocol";
import type { roleCan } from "../../../../shared/roles";
import type { WorkPhase } from "../../../../shared/work";
import type { Option } from "../../ui/select";

export type Action = { accion: string } & Record<string, unknown>;
export type Can = ReturnType<typeof roleCan>;
export type Hu = AzureBoard["hus"][number];

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const DAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const today = () => ymd(new Date());
export const short = (d?: string) => (d ? `${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]}` : "");
export const dayName = (d: string) => `${DAYS[new Date(`${d}T12:00:00`).getDay()]} ${short(d)}`;
export const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export const isTask = (r: AzureRow) => /task|tarea/i.test(r.tipo);
export const kindOf = (r: AzureRow) => (isTask(r) ? "Task" : /user story|historia|backlog|require/i.test(r.tipo) ? "HU" : r.tipo);
export const num = (n: number) => n.toLocaleString("es-CO", { maximumFractionDigits: 2 });

export const PHASES: WorkPhase[] = ["planeado", "en_curso", "entregado", "cerrado"];
export const PHASE: Record<AzureRow["fase"], string> = { planeado: "Planeado", en_curso: "En curso", entregado: "Entregado", cerrado: "Cerrado", removido: "Removido" };
export const phaseOptions = (close: boolean): Array<Option<WorkPhase>> => PHASES.filter((p) => close || p !== "cerrado").map((p) => ({ value: p, label: PHASE[p], dot: p }));
export const isOpen = (r: AzureRow) => r.fase === "planeado" || r.fase === "en_curso";
export const isLate = (r: AzureRow, now = today()) => isOpen(r) && Boolean(r.entrega && r.entrega < now);

export const isMe = (r: { persona: string; correo?: string }, yo: AzureBoard["yo"]) => (r.correo && yo.correo ? plain(r.correo) === plain(yo.correo) : Boolean(yo.nombre) && plain(r.persona) === plain(yo.nombre));

/** Días entre semana del sprint de un item, para elegir su día. */
export function dayOptions(board: AzureBoard, row: AzureRow): Option[] {
  const s = board.sprints.find((x) => x.nombre === row.sprint);
  const days: string[] = [];
  if (s)
    for (const d = new Date(`${s.inicio}T12:00:00`); days.length < 60 && ymd(d) <= s.fin; d.setDate(d.getDate() + 1)) {
      if (d.getDay() % 6) days.push(ymd(d));
    }
  // Sin un sprint con fechas: las próximas tres semanas.
  if (!s) for (const d = new Date(`${today()}T12:00:00`); days.length < 15; d.setDate(d.getDate() + 1)) if (d.getDay() % 6) days.push(ymd(d));
  if (row.entrega && !days.includes(row.entrega)) days.unshift(row.entrega);
  const now = today();
  return days.map((d) => ({ value: d, label: dayName(d), ...(d === now ? { detail: "Hoy" } : {}) }));
}

/** Todo el proyecto, en lugar de un sprint. */
export const WHOLE = "todos";
/** Todos los proyectos a la vez. */
export const ALL_PLACES = "*";
/** Un proyecto como texto, para listas y para recordarlo. Vacío: el del perfil. */
export const placeKey = (p: AzurePlace) => `${p.org}|${p.proyecto}`;
export function placeOf(key: string): AzurePlace | undefined {
  const at = key.indexOf("|");
  return at > 0 ? { org: key.slice(0, at), proyecto: key.slice(at + 1) } : undefined;
}

export const sprintOptions = (board: AzureBoard): Option[] => board.sprints.map((s) => ({ value: s.nombre, label: s.nombre, detail: `${short(s.inicio)} a ${short(s.fin)}${s.actual ? " · Actual" : ""}` }));

/** Un correo escrito en el buscador sirve aunque la persona no esté en el sprint. */
export const otherPerson = (text: string): Option | null => (/^\S+@\S+\.\S+$/.test(text) ? { value: text, label: text, avatar: text } : null);
/** Personas a quienes se puede asignar: primero yo. */
export const personOptions = (board: AzureBoard, nobody = true): Option[] => [
  { value: "yo", label: "Yo", detail: board.yo.correo ?? board.yo.nombre, avatar: board.yo.nombre },
  ...board.personas.filter((p) => p.correo && !isMe({ persona: p.nombre, correo: p.correo }, board.yo)).map((p) => ({ value: p.correo!, label: p.nombre, detail: p.correo, avatar: p.nombre })),
  ...(nobody ? [{ value: "nadie", label: "Sin asignar", avatar: "" }] : []),
];

// ---------- filtros

export type GroupBy = "hu" | "persona" | "estado" | "dia";
export type SortBy = "id" | "entrega" | "estado" | "persona" | "titulo";
export type Prefs = {
  view: "lista" | "tablero";
  /** Proyecto (placeKey), ALL_PLACES o vacío: el del perfil. */
  place: string;
  /** yo, "" (todas) o un correo. */
  person: string;
  phases: WorkPhase[];
  tags: string[];
  late: boolean;
  group: GroupBy;
  sort: SortBy;
  /** Grupos que la persona abrió (true) o cerró (false); los demás, según lo que tengan pendiente. */
  open: Record<string, boolean>;
};
export const NO_FILTERS = { phases: [] as WorkPhase[], tags: [] as string[], late: false };
export const GROUPS: Array<Option<GroupBy>> = [
  { value: "hu", label: "Por HU" },
  { value: "persona", label: "Por persona" },
  { value: "estado", label: "Por estado" },
  { value: "dia", label: "Por día" },
];
export const SORTS: Array<Option<SortBy>> = [
  { value: "id", label: "Como en Azure" },
  { value: "entrega", label: "Por entrega" },
  { value: "estado", label: "Por estado" },
  { value: "persona", label: "Por persona" },
  { value: "titulo", label: "Por título" },
];

const key = (userId: string) => `linky.azure.${userId}`;
export function readPrefs(userId: string, person: string): Prefs {
  const base: Prefs = { view: "lista", place: "", person, ...NO_FILTERS, group: "hu", sort: "id", open: {} };
  try {
    return { ...base, ...(JSON.parse(localStorage.getItem(key(userId)) ?? "{}") as Partial<Prefs>) };
  } catch {
    return base;
  }
}
export function savePrefs(userId: string, p: Prefs) {
  try {
    // Solo lo último que se abrió o cerró: los sprints viejos no se acumulan.
    localStorage.setItem(key(userId), JSON.stringify({ ...p, open: Object.fromEntries(Object.entries(p.open).slice(-300)) }));
  } catch {
    /* sin almacenamiento: no se recuerda */
  }
}

/** Persona, etiqueta y texto: lo que cuenta en el resumen (que a su vez filtra por estado y atraso). */
export function matchesWho(r: AzureRow, p: Prefs, text: string, yo: AzureBoard["yo"]): boolean {
  if (p.person === "yo" ? !isMe(r, yo) : p.person && (r.correo ?? r.persona) !== p.person) return false;
  if (p.tags.length && !p.tags.some((t) => r.etiquetas.includes(t))) return false;
  const q = plain(text.trim());
  return !q || plain(`${r.id} ${r.titulo} ${r.etiquetas.join(" ")} ${r.persona}`).includes(q);
}
export const matchesState = (r: AzureRow, p: Prefs) => (!p.phases.length || (p.phases as string[]).includes(r.fase)) && (!p.late || isLate(r));

export function sorter(by: SortBy): (a: AzureRow, b: AzureRow) => number {
  const order: Record<SortBy, (a: AzureRow, b: AzureRow) => number> = {
    id: () => 0,
    entrega: (a, b) => (a.entrega ?? "9999").localeCompare(b.entrega ?? "9999"),
    estado: (a, b) => PHASES.indexOf(a.fase as WorkPhase) - PHASES.indexOf(b.fase as WorkPhase),
    persona: (a, b) => a.persona.localeCompare(b.persona, "es"),
    titulo: (a, b) => a.titulo.localeCompare(b.titulo, "es"),
  };
  return (a, b) => order[by](a, b) || a.id - b.id;
}

export const progress = (tasks: AzureRow[]) => ({
  done: tasks.filter((t) => t.fase === "entregado" || t.fase === "cerrado").length,
  total: tasks.length,
  hours: tasks.reduce((n, t) => n + (t.hechas ?? 0), 0),
  planned: tasks.reduce((n, t) => n + (t.estimado ?? 0), 0),
});
