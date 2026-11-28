/**
 * Doble HTTP de Azure DevOps (REST 7.1) en memoria: lo usan las pruebas y el modo --mock del CLI.
 * Nunca llama a Azure. Responde con una HU de ejemplo, sus Tasks y el proceso de un equipo con campos propios,
 * y registra cada petición para poder verificar qué se habría escrito.
 */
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

/** Sprints del proyecto de ejemplo (fechas civiles). El 12 es el de las Tasks de ejemplo. */
export const DEMO_ITERATIONS = [
  { name: "Sprint 11", start: "2026-11-02", finish: "2026-11-13" },
  { name: "Sprint 12", start: "2026-11-16", finish: "2026-12-04" },
];

export function createFakeAzure(opts: { org?: string; iterations?: Array<{ name: string; start: string; finish: string }> } = {}): FakeAzure {
  const iterations = opts.iterations ?? DEMO_ITERATIONS;
  const org = (opts.org ?? DEMO_ORG).replace(/\/$/, "");
  const orgPath = new URL(org).pathname.replace(/\/$/, "");
  const items = seed(org);
  const attachments = new Map<string, { fileName: string; bytes: Uint8Array }>();
  const requests: FakeAzureRequest[] = [];
  const faults: Fault[] = [];
  let nextId = 4200;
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
        if (ref === "System.History") continue; // el comentario va al historial, no queda en el campo
        item.fields[ref] = p.value;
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
        const value = IDENTITIES.filter((i) => i.providerDisplayName.toLowerCase() === q || i.properties.Mail.$value.toLowerCase() === q);
        return json({ count: value.length, value });
      }
      return json({ message: "no encontrado" }, 404);
    }
    let p = decodeURIComponent(url.pathname);
    if (!p.startsWith(orgPath)) return json({ message: "otra organización" }, 404);
    p = p.slice(orgPath.length);
    if (p === "/_apis/connectionData") {
      return json({ authenticatedUser: { providerDisplayName: PERSONA.displayName, properties: { Account: { $value: PERSONA.uniqueName } } } });
    }
    const m = /^(?:\/([^/]+))?\/_apis\/wit\/(.+)$/.exec(p);
    if (!m) return json({ message: "ruta no soportada" }, 404);
    const project = m[1];
    const rest = m[2];
    if (project && project !== DEMO_PROJECT) return json({ message: `Proyecto ${project} no existe` }, 404);

    const types = /^workitemtypes\/([^/]+)\/(fields|states)$/.exec(rest);
    if (types && method === "GET") {
      const type = types[1];
      if (types[2] === "fields") return json({ value: type === "Task" ? taskFields() : taskFields().filter((f) => !f.referenceName.startsWith("Custom.")) });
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
      const needle = /CONTAINS '([^']+)'/.exec(q)?.[1] ?? "";
      const isTask = (i: WorkItem) => i.fields["System.WorkItemType"] === "Task";
      // Tasks de la persona (todas las del doble son suyas), opcionalmente de una iteración.
      const iteration = /\[System\.IterationPath\] = '((?:[^']|'')+)'/.exec(q)?.[1]?.replace(/''/g, "'");
      const mine = !needle && /@Me/.test(q) && /\[System\.WorkItemType\] = 'Task'/.test(q);
      const ids = [...items.values()]
        .filter((i) => (mine ? isTask(i) && (!iteration || i.fields["System.IterationPath"] === iteration) : needle && String(i.fields["System.Description"] ?? "").includes(needle)))
        .map((i) => ({ id: i.id }));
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
    if (/^classificationnodes\/iterations/.test(rest) && method === "GET") {
      return json({
        name: DEMO_PROJECT,
        structureType: "iteration",
        hasChildren: iterations.length > 0,
        children: iterations.map((it) => ({ name: it.name, structureType: "iteration", attributes: { startDate: `${it.start}T00:00:00Z`, finishDate: `${it.finish}T00:00:00Z` } })),
      });
    }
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
