/**
 * Doble HTTP de Azure DevOps (REST 7.1) en memoria: lo usan las pruebas y el modo --mock del CLI.
 * Nunca llama a Azure. Responde con una HU de ejemplo, sus Tasks y el proceso de un equipo con campos propios,
 * y registra cada petición para poder verificar qué se habría escrito.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { WorkItem } from "./client.js";

export const DEMO_ORG = "https://dev.azure.com/EjemploOrg";
export const DEMO_PROJECT = "Proyecto Demo";

export type FakeAzureRequest = { method: string; url: string; path: string; body?: unknown; bytes?: Uint8Array };
type Fault = { method?: string; path: RegExp; result: "network" | number; when: "before" | "after" };

export type FakeAzure = {
  fetch: typeof fetch;
  requests: FakeAzureRequest[];
  items: Map<number, WorkItem>;
  attachments: Map<string, { fileName: string; bytes: Uint8Array }>;
  /** Escrituras (POST/PATCH/DELETE), sin lecturas WIQL. */
  writes(): FakeAzureRequest[];
  /** Falla la próxima petición que coincida: antes de procesarla o después (el servidor escribió y la respuesta se perdió). */
  failNext(fault: { method?: string; path: RegExp; result: "network" | number; when?: "before" | "after" }): void;
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const PERSONA = { displayName: "Persona Demo", uniqueName: "persona.demo@ejemplo.com" };
const IDENTITIES = [
  { id: "7d1f6a52-0000-4000-8000-00000000a001", providerDisplayName: "Responsable Demo", properties: { Mail: { $value: "responsable.demo@ejemplo.com" } } },
  { id: "7d1f6a52-0000-4000-8000-00000000a002", providerDisplayName: "Persona Demo", properties: { Mail: { $value: PERSONA.uniqueName } } },
];

/**
 * Con LINKY_AZURE_MOCK_FILE el doble guarda sus datos en ese archivo, para que cada proceso vea lo que escribió el anterior
 * (área de demostración: npm run web:demo). Quién es la persona lo dice azure-demo.json en su directorio de datos.
 */
type Saved = { people: Array<{ name: string; email: string }>; iterations: Array<{ name: string; start: string; finish: string }>; items: WorkItem[]; nextId: number; comments?: Record<string, Array<{ text: string; createdBy: { displayName: string }; createdDate: string }>> };
function savedWorld() {
  const file = process.env.LINKY_AZURE_MOCK_FILE;
  if (!file || !existsSync(file)) return null;
  const world = JSON.parse(readFileSync(file, "utf8")) as Saved;
  const own = path.join(process.env.LINKY_DATA_DIR ?? "", "azure-demo.json");
  const me = existsSync(own) ? (JSON.parse(readFileSync(own, "utf8")) as { name: string; email: string }) : world.people[0];
  return { world, me: { displayName: me.name, uniqueName: me.email }, save: () => writeFileSync(file, JSON.stringify(world, null, 1)) };
}

function taskFields() {
  const f = (referenceName: string, name: string, type: string, extra: Record<string, unknown> = {}) => ({ referenceName, name, type, alwaysRequired: false, readOnly: false, ...extra });
  return [
    f("System.Title", "Title", "string", { alwaysRequired: true }),
    f("System.Description", "Description", "html"),
    f("System.State", "State", "string"),
    f("System.Reason", "Reason", "string"),
    f("System.Tags", "Tags", "plainText"),
    f("System.AssignedTo", "Assigned To", "identity"),
    f("System.IterationPath", "Iteration Path", "treePath"),
    f("System.AreaPath", "Area Path", "treePath"),
    f("System.History", "History", "history"),
    f("System.CreatedDate", "Created Date", "dateTime", { readOnly: true }),
    f("Microsoft.VSTS.Common.Activity", "Activity", "string", { alwaysRequired: true, allowedValues: ["Deployment", "Design", "Development", "Documentation", "Requirements", "Testing"] }),
    f("Custom.SubActividad", "SubActividad", "string", { alwaysRequired: true, allowedValues: ["Análisis", "Construcción", "Pruebas", "Despliegue"] }),
    f("Microsoft.VSTS.Scheduling.OriginalEstimate", "Original Estimate", "double", { alwaysRequired: true }),
    f("Microsoft.VSTS.Scheduling.CompletedWork", "Completed Work", "double"),
    f("Microsoft.VSTS.Scheduling.RemainingWork", "Remaining Work", "double"),
    f("Microsoft.VSTS.Scheduling.StartDate", "Start Date", "dateTime"),
    f("Microsoft.VSTS.Scheduling.TargetDate", "Target Date", "dateTime"),
    f("Custom.FechadeEntregaReal", "Fecha de Entrega Real", "dateTime"),
    f("Custom.TicketAsociado", "Ticket Asociado", "string"),
  ];
}

const TASK_STATES = [
  { name: "En Planeación", category: "Proposed" },
  { name: "En Curso", category: "InProgress" },
  { name: "Entregado", category: "Resolved" },
  { name: "Cerrado", category: "Completed" },
  { name: "Removido", category: "Removed" },
];
const HU_STATES = [
  { name: "Nuevo", category: "Proposed" },
  { name: "En Curso", category: "InProgress" },
  { name: "Cerrado", category: "Completed" },
];

function seed(org: string): Map<number, WorkItem> {
  const iteration = `${DEMO_PROJECT}\\Sprint 12`;
  const area = `${DEMO_PROJECT}\\Datos`;
  const assigned = { ...PERSONA };
  const child = (id: number) => ({ rel: "System.LinkTypes.Hierarchy-Forward", url: `${org}/_apis/wit/workItems/${id}` });
  const parent = { rel: "System.LinkTypes.Hierarchy-Reverse", url: `${org}/_apis/wit/workItems/4100` };
  const task = (id: number, rev: number, fields: Record<string, unknown>): WorkItem => ({
    id,
    rev,
    fields: {
      "System.WorkItemType": "Task",
      "System.TeamProject": DEMO_PROJECT,
      "System.IterationPath": iteration,
      "System.AreaPath": area,
      "System.AssignedTo": assigned,
      "System.Parent": 4100,
      "System.Tags": "Equipo Datos",
      "Microsoft.VSTS.Common.Activity": "Development",
      "Custom.SubActividad": "Construcción",
      ...fields,
    },
    relations: [parent],
  });
  return new Map<number, WorkItem>([
    [
      4100,
      {
        id: 4100,
        rev: 7,
        fields: {
          "System.WorkItemType": "User Story",
          "System.TeamProject": DEMO_PROJECT,
          "System.Title": "Tablero de seguimiento de solicitudes por canal",
          "System.State": "En Curso",
          "System.IterationPath": iteration,
          "System.AreaPath": area,
        },
        relations: [child(4101), child(4102), child(4103)],
      },
    ],
    [
      4101,
      task(4101, 9, {
        "System.Title": "Diseñar modelo de datos del tablero - Datos",
        "System.State": "Entregado",
        "System.Description": "<div>Se definió el modelo de datos de solicitudes por canal.</div>",
        "Microsoft.VSTS.Scheduling.OriginalEstimate": 4,
        "Microsoft.VSTS.Scheduling.CompletedWork": 4,
        "Microsoft.VSTS.Scheduling.StartDate": "2026-11-17T12:00:00Z",
        "Custom.FechadeEntregaReal": "2026-11-18T12:00:00Z",
      }),
    ],
    [
      4102,
      task(4102, 5, {
        "System.Title": "Construir consulta de solicitudes por canal - Datos",
        "System.State": "En Curso",
        "System.Description": "<div>Consulta base de solicitudes agrupadas por canal.</div>",
        "Microsoft.VSTS.Scheduling.OriginalEstimate": 6,
        "Microsoft.VSTS.Scheduling.CompletedWork": 3,
        "Microsoft.VSTS.Scheduling.StartDate": "2026-11-19T12:00:00Z",
        "Custom.TicketAsociado": "SOL-311",
      }),
    ],
    [
      4103,
      task(4103, 3, {
        "System.Title": "Publicar tablero en el espacio del equipo - Datos",
        "System.State": "En Planeación",
        "System.Description": "<div>Publicar el tablero y dar acceso al equipo.</div>",
        "Microsoft.VSTS.Scheduling.OriginalEstimate": 3,
        "Microsoft.VSTS.Scheduling.CompletedWork": 0,
        "Microsoft.VSTS.Scheduling.StartDate": "2026-11-21T12:00:00Z",
      }),
    ],
  ]);
}

async function readBody(init?: RequestInit): Promise<{ body?: unknown; bytes?: Uint8Array }> {
  const b = init?.body;
  if (b == null) return {};
  if (typeof b === "string") {
    try {
      return { body: JSON.parse(b) };
    } catch {
      return { body: b };
    }
  }
  if (b instanceof Uint8Array) return { bytes: new Uint8Array(b) };
  if (b instanceof ArrayBuffer) return { bytes: new Uint8Array(b) };
  return { body: String(b) };
}

/** Las condiciones de WIQL que Linky usa: igual, IN, CONTAINS, UNDER y comparaciones, unidas por AND (y OR entre paréntesis). */
function matchWiql(query: string, all: WorkItem[], me = PERSONA.uniqueName): WorkItem[] {
  const where = /WHERE ([\s\S]*?)(?: ORDER BY |$)/.exec(query)?.[1] ?? "";
  const textOf = (i: WorkItem, ref: string) => {
    if (ref === "System.Id") return String(i.id);
    const v = i.fields[ref];
    return v && typeof v === "object" ? String((v as { uniqueName?: string }).uniqueName ?? "") : String(v ?? "");
  };
  const one = (i: WorkItem, c: string): boolean => {
    const m = /^\[([\w.]+)\] (=|IN|CONTAINS|UNDER|>=|<=|<>|<|>) ([\s\S]+)$/.exec(c.trim());
    if (!m) return false;
    const raw = m[3].replace(/@Me/g, `'${me}'`);
    const values = raw.startsWith("(") ? [...raw.matchAll(/'((?:[^']|'')*)'|(\d+)/g)].map((x) => x[1] ?? x[2]) : [raw.replace(/^'|'$/g, "")];
    const list = values.map((v) => v.replace(/''/g, "'").toLowerCase());
    const have = textOf(i, m[1]).toLowerCase();
    // El doble no guarda cuándo cambió cada item: todos cuentan como recientes.
    if (m[1] === "System.ChangedDate") return true;
    if (m[2] === "CONTAINS") return have.includes(list[0]);
    if (m[2] === "UNDER") return have === list[0] || have.startsWith(`${list[0]}\\`);
    if (m[2] === "<>") return have !== list[0];
    if (m[2] === "<" || m[2] === ">") return Boolean(have) && (m[2] === "<" ? have < list[0] : have.slice(0, 10) > list[0]);
    return list.includes(have);
  };
  const split = (s: string, word: "AND" | "OR") => {
    const out: string[] = [];
    let depth = 0;
    let quoted = false;
    let from = 0;
    for (let k = 0; k < s.length; k++) {
      if (s[k] === "'") quoted = !quoted;
      else if (!quoted && s[k] === "(") depth++;
      else if (!quoted && s[k] === ")") depth--;
      else if (!quoted && !depth && s.startsWith(` ${word} `, k)) {
        out.push(s.slice(from, k));
        from = k + word.length + 2;
      }
    }
    return [...out, s.slice(from)];
  };
  const test = (i: WorkItem, c: string): boolean => {
    const ands = split(c, "AND");
    if (ands.length > 1) return ands.every((x) => test(i, x));
    const ors = split(c, "OR");
    if (ors.length > 1) return ors.some((x) => test(i, x));
    const t = c.trim();
    return t.startsWith("(") && t.endsWith(")") ? test(i, t.slice(1, -1)) : one(i, t);
  };
  return all.filter((i) => test(i, where));
}

/** Sprints del proyecto de ejemplo (fechas civiles). El 12 es el de las Tasks de ejemplo. */
export const DEMO_ITERATIONS = [
  { name: "Sprint 11", start: "2026-11-02", finish: "2026-11-13" },
  { name: "Sprint 12", start: "2026-11-16", finish: "2026-12-04" },
];

export function createFakeAzure(opts: { org?: string; iterations?: Array<{ name: string; start: string; finish: string }> } = {}): FakeAzure {
  const saved = savedWorld();
  const me = saved?.me ?? PERSONA;
  const iterations = saved?.world.iterations ?? (opts.iterations ?? DEMO_ITERATIONS).map((i) => ({ ...i }));
  const org = (opts.org ?? DEMO_ORG).replace(/\/$/, "");
  const orgPath = new URL(org).pathname.replace(/\/$/, "");
  const items = saved ? new Map(saved.world.items.map((i) => [i.id, i])) : seed(org);
  const identities = saved ? saved.world.people.map((p, n) => ({ id: `7d1f6a52-0000-4000-8000-0000000${String(n).padStart(5, "0")}`, providerDisplayName: p.name, properties: { Mail: { $value: p.email } } })) : IDENTITIES;
  const attachments = new Map<string, { fileName: string; bytes: Uint8Array }>();
  const requests: FakeAzureRequest[] = [];
  const faults: Fault[] = [];
  let nextId = saved?.world.nextId ?? 4200;
  let nextAtt = 1;

  function applyPatch(item: WorkItem, patch: Array<{ op: string; path: string; value: unknown }>): Response | null {
    for (const p of patch) {
      if (p.op === "test" && p.path === "/rev" && p.value !== item.rev) {
        return json({ message: `TF26071: el work item ${item.id} cambió (rev ${item.rev}, se esperaba ${String(p.value)}).` }, 412);
      }
    }
    item.relations ??= [];
    for (const p of patch) {
      if (p.op === "test") continue;
      if (p.path.startsWith("/fields/")) {
        const ref = p.path.slice("/fields/".length);
        if (ref === "System.History") {
          // El comentario va al historial, no queda en el campo.
          if (saved) ((saved.world.comments ??= {})[item.id] ??= []).unshift({ text: String(p.value), createdBy: { displayName: me.displayName }, createdDate: new Date().toISOString() });
          continue;
        }
        if (saved && ref === "System.AssignedTo" && typeof p.value === "string") {
          const who = saved.world.people.find((x) => x.email === p.value || x.name === p.value);
          if (who) {
            item.fields[ref] = { displayName: who.name, uniqueName: who.email };
            continue;
          }
        }
        item.fields[ref] = p.value;
      } else if (p.op === "remove" && p.path.startsWith("/relations/")) {
        item.relations.splice(Number(p.path.split("/").pop()), 1);
      } else if (p.path === "/relations/-") {
        const rel = p.value as { rel: string; url: string; attributes?: Record<string, unknown> };
        item.relations.push(rel);
        if (rel.rel === "System.LinkTypes.Hierarchy-Reverse") item.fields["System.Parent"] = Number(rel.url.split("/").pop());
      }
    }
    item.rev += 1;
    return null;
  }

  async function route(method: string, url: URL, req: FakeAzureRequest): Promise<Response> {
    if (url.hostname.startsWith("vssps.")) {
      if (url.pathname.endsWith("/_apis/identities")) {
        const q = (url.searchParams.get("filterValue") ?? "").toLowerCase();
        const value = identities.filter((i) => i.providerDisplayName.toLowerCase() === q || i.properties.Mail.$value.toLowerCase() === q);
        return json({ count: value.length, value });
      }
      return json({ message: "no encontrado" }, 404);
    }
    let p = decodeURIComponent(url.pathname);
    if (!p.startsWith(orgPath)) return json({ message: "otra organización" }, 404);
    p = p.slice(orgPath.length);
    if (p === "/_apis/connectionData") {
      return json({ authenticatedUser: { providerDisplayName: me.displayName, properties: { Account: { $value: me.uniqueName } } } });
    }
    if (/^\/_apis\/projects\/[^/]+\/teams$/.test(p)) return json({ value: [{ name: "Equipo Datos" }, { name: "Otro equipo" }] });
    const board = /^\/[^/]+\/([^/]+)\/_apis\/work\/teamsettings\/iterations$/.exec(p);
    if (board) {
      if (method === "POST") return json({ id: (req.body as { id?: string }).id });
      return json({ value: board[1] === "Equipo Datos" ? iterations.map((i) => ({ path: `${DEMO_PROJECT}\\${i.name}` })) : [] });
    }
    const m = /^(?:\/([^/]+))?\/_apis\/wit\/(.+)$/.exec(p);
    if (!m) return json({ message: "ruta no soportada" }, 404);
    const project = m[1];
    const rest = m[2];
    if (project && project !== DEMO_PROJECT) return json({ message: `Proyecto ${project} no existe` }, 404);

    const types = /^workitemtypes\/([^/]+)\/(fields|states)$/.exec(rest);
    if (types && method === "GET") {
      const type = types[1];
      if (types[2] === "fields") return json({ value: type === "Task" ? taskFields() : taskFields().filter((f) => !f.referenceName.startsWith("Custom.")).map((f) => ({ ...f, alwaysRequired: f.referenceName === "System.Title" })) });
      return json({ value: type === "Task" ? TASK_STATES : HU_STATES });
    }
    if (rest === "attachments" && method === "POST") {
      const id = `00000000-0000-4000-8000-${String(nextAtt++).padStart(12, "0")}`;
      const fileName = url.searchParams.get("fileName") ?? "adjunto";
      attachments.set(id, { fileName, bytes: req.bytes ?? new Uint8Array() });
      return json({ id, url: `${org}/_apis/wit/attachments/${id}?fileName=${encodeURIComponent(fileName)}` });
    }
    if (rest === "wiql" && method === "POST") {
      const q = String((req.body as { query?: string })?.query ?? "");
      const ids = matchWiql(q, [...items.values()], me.uniqueName).map((i) => ({ id: i.id }));
      return json({ workItems: ids });
    }
    if (rest === "workitemsbatch" && method === "POST") {
      const b = req.body as { ids?: number[]; fields?: string[] };
      const value = (b.ids ?? [])
        .map((id) => items.get(id))
        .filter((i): i is WorkItem => Boolean(i))
        .map((i) => ({ id: i.id, rev: i.rev, fields: Object.fromEntries((b.fields ?? []).filter((f) => i.fields[f] !== undefined).map((f) => [f, structuredClone(i.fields[f])])) }));
      return json({ count: value.length, value });
    }
    const node = /^classificationnodes\/iterations(?:\/(.+))?$/.exec(rest);
    if (node && method === "GET") {
      return json({
        id: 1,
        name: DEMO_PROJECT,
        structureType: "iteration",
        hasChildren: iterations.length > 0,
        children: iterations.map((it, i) => ({ id: 10 + i, name: it.name, structureType: "iteration", attributes: { startDate: `${it.start}T00:00:00Z`, finishDate: `${it.finish}T00:00:00Z` } })),
      });
    }
    if (node) {
      const b = (req.body ?? {}) as { name?: string; attributes?: { startDate?: string; finishDate?: string } };
      const days = { ...(b.attributes?.startDate ? { start: b.attributes.startDate.slice(0, 10) } : {}), ...(b.attributes?.finishDate ? { finish: b.attributes.finishDate.slice(0, 10) } : {}) };
      const at = iterations.findIndex((i) => i.name === node[1]);
      if (method === "POST") iterations.push({ name: b.name ?? "", start: "", finish: "", ...days });
      else if (at < 0) return json({ message: "no existe la iteración" }, 404);
      else if (method === "DELETE") iterations.splice(at, 1);
      else iterations[at] = { ...iterations[at], ...(b.name ? { name: b.name } : {}), ...days };
      return method === "DELETE" ? new Response(null, { status: 204 }) : json({ identifier: `iteracion-${b.name ?? node[1]}`, name: b.name ?? node[1] });
    }
    const talk = /^workItems\/(\d+)\/comments$/i.exec(rest);
    if (talk) return json({ comments: saved?.world.comments?.[talk[1]] ?? [] });
    const create = /^workitems\/\$(.+)$/.exec(rest);
    if (create && method === "POST") {
      const id = nextId++;
      const item: WorkItem = {
        id,
        rev: 0,
        fields: { "System.WorkItemType": create[1], "System.TeamProject": DEMO_PROJECT, "System.State": create[1] === "Task" ? "En Planeación" : "Nuevo" },
        relations: [],
      };
      applyPatch(item, req.body as Array<{ op: string; path: string; value: unknown }>);
      item.url = `${org}/_apis/wit/workItems/${id}`;
      items.set(id, item);
      return json(item);
    }
    const one = /^workitems\/(\d+)$/.exec(rest);
    if (one) {
      const item = items.get(Number(one[1]));
      if (!item) return json({ message: `Work item ${one[1]} no existe` }, 404);
      if (method === "GET") return json(structuredClone(item));
      if (method === "PATCH") {
        const err = applyPatch(item, req.body as Array<{ op: string; path: string; value: unknown }>);
        return err ?? json(structuredClone(item));
      }
    }
    return json({ message: `ruta no soportada: ${method} ${p}` }, 404);
  }

  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(href);
    const method = (init?.method ?? "GET").toUpperCase();
    const req: FakeAzureRequest = { method, url: href, path: decodeURIComponent(url.pathname), ...(await readBody(init)) };
    requests.push(req);
    const i = faults.findIndex((f) => (!f.method || f.method === method) && f.path.test(req.path));
    const fault = i >= 0 ? faults.splice(i, 1)[0] : undefined;
    if (fault?.when === "before") {
      if (fault.result === "network") throw new TypeError("fetch failed");
      return json({ message: "falla simulada" }, fault.result);
    }
    const res = await route(method, url, req);
    if (saved && method !== "GET" && !/\/(wiql|workitemsbatch)$/.test(req.path)) {
      Object.assign(saved.world, { items: [...items.values()], nextId, iterations });
      saved.save();
    }
    if (fault) {
      if (fault.result === "network") throw new TypeError("fetch failed");
      return json({ message: "falla simulada" }, fault.result);
    }
    return res;
  }) as typeof fetch;

  return {
    fetch: fakeFetch,
    requests,
    items,
    attachments,
    writes: () => requests.filter((r) => r.method !== "GET" && !r.path.endsWith("/wiql") && !r.path.endsWith("/workitemsbatch")),
    failNext: (f) => faults.push({ ...f, when: f.when ?? "before" }),
  };
}
