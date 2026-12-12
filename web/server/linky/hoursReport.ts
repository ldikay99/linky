/**
 * Informe de horas del sprint (solo lectura). Cada persona lo corre con SU espacio y SUS credenciales
 * (`report hours` del CLI): quien administra el área ve el resultado de todas, nunca sus tokens ni sus sesiones, y
 * nada se escribe en Azure ni en Ripor. El resultado de cada persona se guarda unos minutos para no volver a leer
 * Azure y Ripor en cada apertura; `force` lo lee de nuevo.
 */
import { loadAzureOrgs } from "../../../agent/lib/azure/orgs.js";
import type { HoursPerson, HoursReport, HoursSprintItem, TeamHours } from "../../shared/hours.js";
import type { UserRow } from "../store/db.js";
import { cliError } from "./cliError.js";
import { cli, serializedFor, type CliResult, type Workspace } from "./workspace.js";

/** De dónde sale el informe de una persona: sus conexiones y el CLI. Las pruebas lo reemplazan por uno en memoria. */
export type HoursSource = {
  /** ¿Tiene Azure conectado? Sin Azure no hay informe y no se lanza el CLI. */
  connected(ws: Workspace): Promise<boolean>;
  run(ws: Workspace, args: string[]): Promise<CliResult>;
};

export const cliHoursSource: HoursSource = {
  connected: async (ws) => (await loadAzureOrgs(ws.linkyDir)).orgs.length > 0,
  // Ripor puede renovar su sesión con el navegador de la persona: va en su cola, de a una.
  run: (ws, args) => cli(ws, args, { timeoutMs: 270_000 }),
};

const CACHE_MS = 5 * 60_000;
const PARALLEL = 3;

type Hit = { at: number; value: HoursPerson };

/** Texto del CLI para la persona: sin comandos ni rutas (en la web se usan botones y pantallas). */
const plain = (text: string) => cliError(JSON.stringify({ error: text }));

/** Solo lo que muestra la pantalla; `withTasks` agrega las Tasks (solo en el informe propio). */
function toReport(json: Record<string, unknown>, withTasks: boolean): HoursReport {
  const j = json as Partial<HoursReport> & { errores?: Record<string, string>; tasks?: Array<{ id: number; title: string; horas: number; url: string }> };
  const errores = j.errores ? Object.fromEntries(Object.entries(j.errores).map(([k, v]) => [k, plain(String(v))])) : undefined;
  return {
    sprint: j.sprint!,
    hoy: j.hoy!,
    dias: j.dias ?? [],
    totales: j.totales!,
    diasConDiferencias: j.diasConDiferencias ?? [],
    ...(withTasks ? { tasks: (j.tasks ?? []).map((t) => ({ id: t.id, title: t.title, horas: t.horas, url: t.url })) } : {}),
    sprintsDisponibles: j.sprintsDisponibles ?? [],
    fuentes: j.fuentes ?? { azure: true, ripor: false },
    ...(errores && Object.keys(errores).length ? { errores } : {}),
    avisos: (j.avisos ?? []).map(plain),
  };
}

export function createHoursReports(source: HoursSource = cliHoursSource) {
  const cache = new Map<string, Hit>();
  const inflight = new Map<string, Promise<HoursPerson>>();

  const identity = (u: UserRow) => ({ id: u.id, name: u.name || u.email || "", email: u.email });

  async function read(user: UserRow, ws: Workspace, sprint: string | undefined, withTasks: boolean): Promise<HoursPerson> {
    const base = identity(user);
    if (!(await source.connected(ws).catch(() => false))) return { ...base, status: "sin_conectar" };
    const args = ["report", "hours", ...(sprint ? [`--sprint=${sprint}`] : [])];
    const r = await serializedFor(user.id, () => source.run(ws, args));
    const json = r.json as Record<string, unknown> | null;
    if (!r.ok || !json || json.ok === false || !json.sprint) return { ...base, status: "error", error: cliError(r.text) };
    return { ...base, status: "ok", report: toReport(json, withTasks) };
  }

  /** Informe de una persona (con sus Tasks si `withTasks`), guardado unos minutos; lecturas simultáneas comparten una sola. */
  async function person(user: UserRow, ws: Workspace, opts: { sprint?: string; force?: boolean; withTasks?: boolean }): Promise<HoursPerson> {
    const withTasks = opts.withTasks ?? false;
    const key = `${user.id}|${opts.sprint ?? ""}|${withTasks ? "t" : ""}`;
    const hit = cache.get(key);
    if (!opts.force && hit && Date.now() - hit.at < CACHE_MS) return hit.value;
    const running = inflight.get(key);
    if (running) return running;
    const p = read(user, ws, opts.sprint, withTasks)
      .then((value) => {
        // Solo se guarda lo leído: un error o una cuenta sin conectar se vuelve a mirar en la próxima apertura.
        if (value.status === "ok") cache.set(key, { at: Date.now(), value });
        return value;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }

  /** Todas las personas activas, de a PARALLEL; el orden es por nombre. */
  async function team(users: UserRow[], workspaceOf: (u: UserRow) => Workspace, opts: { sprint?: string; force?: boolean }): Promise<TeamHours> {
    const active = users.filter((u) => !u.disabledAt).sort((a, b) => (a.name || a.email || "").localeCompare(b.name || b.email || "", "es"));
    const people: HoursPerson[] = new Array(active.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(PARALLEL, active.length) }, async () => {
        while (next < active.length) {
          const i = next++;
          people[i] = await person(active[i], workspaceOf(active[i]), opts).catch(() => ({ ...identity(active[i]), status: "error" as const, error: "No se pudo leer el informe." }));
        }
      }),
    );
    const reports = people.flatMap((p) => (p.report ? [p.report] : []));
    const fechas = [...new Set(reports.flatMap((r) => r.dias.map((d) => d.fecha)))].sort();
    const sprints = new Map<string, HoursSprintItem>();
    for (const r of reports) for (const s of r.sprintsDisponibles) if (!sprints.has(s.nombre)) sprints.set(s.nombre, s);
    return {
      generatedAt: Date.now(),
      sprint: opts.sprint ?? null,
      sprintLabel: [...new Set(reports.map((r) => r.sprint.nombre))].join(", "),
      fechas,
      sprintsDisponibles: [...sprints.values()].sort((a, b) => b.inicio.localeCompare(a.inicio)),
      people,
    };
  }

  /** Olvida lo guardado de una persona (al borrar sus datos o cambiar sus conexiones). */
  const invalidate = (userId: string) => {
    for (const k of [...cache.keys()]) if (k.startsWith(`${userId}|`)) cache.delete(k);
  };

  return { person, team, invalidate };
}

export type HoursReports = ReturnType<typeof createHoursReports>;
