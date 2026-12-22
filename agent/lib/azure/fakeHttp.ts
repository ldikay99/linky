/**
 * Doble HTTP de Azure DevOps (REST 7.1) en memoria: lo usan las pruebas y el modo --mock del CLI.
 * Nunca llama a Azure. Responde con una HU de ejemplo, sus Tasks y el proceso de un equipo con campos propios,
 * y registra cada petición para poder verificar qué se habría escrito.
 */
import type { WorkItem } from "./client.js";

export const DEMO_ORG = "https://dev.azure.com/EjemploOrg";
export const DEMO_PROJECT = "Proyecto Demo";
/** Un segundo proyecto, sin sprints con fechas. */
export const DEMO_OTHER = "Proyecto Anexo";
/** «Hoy» de los datos de ejemplo (dentro del Sprint 12): lo usa `report team-review --mock` si no se indica --date. */
export const DEMO_TODAY = "2026-11-27";

export type FakeAzureRequest = { method: string; url: string; path: string; body?: unknown; bytes?: Uint8Array };
type Fault = { method?: string; path: RegExp; result: "network" | number; when: "before" | "after" };

export type FakeAzure = {
  fetch: typeof fetch;
  requests: FakeAzureRequest[];
  items: Map<number, WorkItem>;
  attachments: Map<string, { fileName: string; bytes: Uint8Array }>;
  /** Comentarios (HTML) de cada work item; con `createdDate`, cuándo se escribió. */
  comments: Map<number, Array<string | { text: string; createdDate: string }>>;
  /** Escrituras (POST/PATCH/DELETE), sin lecturas WIQL. */
  writes(): FakeAzureRequest[];
  /** Falla la próxima petición que coincida: antes de procesarla o después (el servidor escribió y la respuesta se perdió). */
  failNext(fault: { method?: string; path: RegExp; result: "network" | number; when?: "before" | "after" }): void;
  /** Azure niega crear HU (también al validar con validateOnly) a esta credencial: como un proyecto sin ese permiso. */
  denyHu(on?: boolean): void;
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

/** Las condiciones de WIQL que Linky usa: igual, IN, CONTAINS, UNDER y comparaciones, unidas por AND (y OR entre paréntesis). */
function matchWiql(query: string, all: WorkItem[]): WorkItem[] {
  // ASOF (consultar el pasado): el doble no guarda historia, responde con lo de ahora.
  const where = /WHERE ([\s\S]*?)(?: ORDER BY | ASOF |$)/.exec(query)?.[1] ?? "";
  const textOf = (i: WorkItem, ref: string) => {
    if (ref === "System.Id") return String(i.id);
    const level = /^System\.IterationLevel(\d)$/.exec(ref);
    if (level) return String(i.fields["System.IterationPath"] ?? "").split("\\")[Number(level[1]) - 1] ?? "";
    const v = i.fields[ref];
    return v && typeof v === "object" ? String((v as { uniqueName?: string }).uniqueName ?? "") : String(v ?? "");
  };
  const one = (i: WorkItem, c: string): boolean => {
    const m = /^\[([\w.]+)\] (=|NOT IN|IN|CONTAINS|UNDER|>=|<=|<>|<|>) ([\s\S]+)$/.exec(c.trim());
    if (!m) return false;
    const raw = m[3].replace(/@Me/g, `'${PERSONA.uniqueName}'`);
    const values = raw.startsWith("(") ? [...raw.matchAll(/'((?:[^']|'')*)'|(\d+)/g)].map((x) => x[1] ?? x[2]) : [raw.replace(/^'|'$/g, "")];
    const list = values.map((v) => v.replace(/''/g, "'").toLowerCase());
    const have = textOf(i, m[1]).toLowerCase();
    // Sin System.ChangedDate guardado, el item cuenta como reciente.
    if (m[1] === "System.ChangedDate" && !have) return true;
    if (m[1] === "System.ChangedDate" && m[2] === ">=") return have.slice(0, 10) >= list[0].slice(0, 10);
    if (m[2] === "NOT IN") return !list.includes(have);
    // En una identidad, Azure busca en «Nombre <correo>».
    if (m[2] === "CONTAINS") {
      const v = i.fields[m[1]];
      const full = v && typeof v === "object" ? `${(v as { displayName?: string }).displayName ?? ""} <${(v as { uniqueName?: string }).uniqueName ?? ""}>`.toLowerCase() : have;
      return full.includes(list[0]);
    }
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

/** `identities`: más personas de la organización (las encuentra la búsqueda de identidades por nombre o correo). */
export function createFakeAzure(opts: { org?: string; iterations?: Array<{ name: string; start: string; finish: string }>; identities?: Array<{ displayName: string; mail: string }> } = {}): FakeAzure {
  const people = [...IDENTITIES, ...(opts.identities ?? []).map((p, i) => ({ id: `7d1f6a52-0000-4000-8000-${String(0xb000 + i).padStart(12, "0")}`, providerDisplayName: p.displayName, properties: { Mail: { $value: p.mail } } }))];
  const iterations = (opts.iterations ?? DEMO_ITERATIONS).map((i) => ({ ...i }));
  const org = (opts.org ?? DEMO_ORG).replace(/\/$/, "");
  const orgPath = new URL(org).pathname.replace(/\/$/, "");
  const items = seed(org);
  const attachments = new Map<string, { fileName: string; bytes: Uint8Array }>();
  const comments = new Map<number, Array<string | { text: string; createdDate: string }>>();
  const requests: FakeAzureRequest[] = [];
  const faults: Fault[] = [];
  let nextId = 4200;
  let nextAtt = 1;
  let huDenied = false;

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
        const value = people.filter((i) => i.providerDisplayName.toLowerCase() === q || i.properties.Mail.$value.toLowerCase() === q);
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
    if (p === "/_apis/projects") return json({ value: [{ name: DEMO_PROJECT }, { name: DEMO_OTHER }] });
    if (/^\/_apis\/projects\/[^/]+\/teams$/.test(p)) return json({ value: [{ name: "Equipo Datos" }, { name: "Otro equipo" }] });
    const proj = /^\/_apis\/projects\/([^/]+)$/.exec(p);
    if (proj) return json({ name: proj[1], defaultTeam: { id: "equipo-datos", name: "Equipo Datos" } });
    if (/^\/_apis\/projects\/[^/]+\/teams\/equipo-datos\/members$/.test(p)) {
      return json({ value: [{ identity: { ...PERSONA } }, { identity: { displayName: "Responsable Demo", uniqueName: "responsable.demo@ejemplo.com" } }, { identity: { displayName: "[Proyecto]\\Equipo", uniqueName: "vstfs:///grupo", isContainer: true } }] });
    }
    const board = /^\/[^/]+\/([^/]+)\/_apis\/work\/teamsettings\/iterations$/.exec(p);
    if (board) {
      if (method === "POST") return json({ id: (req.body as { id?: string }).id });
      return json({ value: board[1] === "Equipo Datos" ? iterations.map((i) => ({ path: `${DEMO_PROJECT}\\${i.name}` })) : [] });
    }
    const m = /^(?:\/([^/]+))?\/_apis\/wit\/(.+)$/.exec(p);
    if (!m) return json({ message: "ruta no soportada" }, 404);
    const project = m[1];
    const rest = m[2];
    if (project === DEMO_OTHER && rest.startsWith("classificationnodes/iterations")) return json({ id: 2, name: DEMO_OTHER, structureType: "iteration", hasChildren: false });
    if (project && project !== DEMO_PROJECT && project !== DEMO_OTHER) return json({ message: `Proyecto ${project} no existe` }, 404);

    if (rest === "workitemtypes" && method === "GET") return json({ value: [{ name: "Task" }, { name: "User Story" }, { name: "Bug" }] });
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
      const ids = matchWiql(q, [...items.values()]).map((i) => ({ id: i.id }));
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
    const commented = /^workItems\/(\d+)\/comments$/i.exec(rest);
    if (commented && method === "GET") return json({ comments: (comments.get(Number(commented[1])) ?? []).map((c, k) => ({ id: k + 1, ...(typeof c === "string" ? { text: c } : c) })) });
    if (commented) return json({ id: 1 });
    const create = /^workitems\/\$(.+)$/.exec(rest);
    if (create && method === "POST") {
      if (huDenied && /user story|historia/i.test(create[1])) {
        return json({ message: "TF237111: The current user does not have permissions to save work items under the specified area path.", typeKey: "WorkItemUnauthorizedAccessException" }, 403);
      }
      // Validar no guarda nada: revisa las reglas y responde como si lo hubiera creado, sin número.
      if (url.searchParams.get("validateOnly") === "true") {
        const title = (req.body as Array<{ path: string; value: unknown }>).find((x) => x.path === "/fields/System.Title")?.value;
        if (!title) return json({ message: "TF401320: Rule Error for field Title. Error code: Required, InvalidEmpty." }, 400);
        return json({ id: 0, rev: 0, fields: { "System.WorkItemType": create[1], "System.Title": title } });
      }
      const id = nextId++;
      const item: WorkItem = {
        id,
        rev: 0,
        fields: { "System.WorkItemType": create[1], "System.TeamProject": project ?? DEMO_PROJECT, "System.State": create[1] === "Task" ? "En Planeación" : "Nuevo" },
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
      if (method === "DELETE") {
        items.delete(item.id);
        return json({ id: item.id });
      }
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
    comments,
    writes: () => requests.filter((r) => r.method !== "GET" && !r.path.endsWith("/wiql") && !r.path.endsWith("/workitemsbatch") && !/[?&]validateOnly=true/.test(r.url)),
    failNext: (f) => faults.push({ ...f, when: f.when ?? "before" }),
    denyHu: (on = true) => {
      huDenied = on;
    },
  };
}

/**
 * El doble del modo --mock del CLI. Con LINKY_AZURE_MOCK_HU=denegado, Azure niega crear HU (para probar ese camino); con
 * LINKY_AZURE_MOCK_AREA=1 trae además un servicio (Feature) con HU del formato del área.
 */
export function mockAzure(): FakeAzure {
  const fake = createFakeAzure();
  if (process.env.LINKY_AZURE_MOCK_HU === "denegado") fake.denyHu();
  if (process.env.LINKY_AZURE_MOCK_AREA === "1") seedArea(fake);
  return fake;
}

/** Un servicio del área: su Feature y dos HU con el título del área (HU_<consecutivo>_<código>_<CECO>_<NOMBRE>) y la etiqueta del líder. */
function seedArea(fake: FakeAzure) {
  const org = DEMO_ORG.replace(/\/$/, "");
  const owner = { displayName: "Responsable Demo", uniqueName: "responsable.demo@ejemplo.com" };
  const link = (rel: string, id: number) => ({ rel: `System.LinkTypes.Hierarchy-${rel}`, url: `${org}/_apis/wit/workItems/${id}` });
  fake.items.set(9001, {
    id: 9001,
    rev: 1,
    fields: { "System.WorkItemType": "Feature", "System.TeamProject": DEMO_PROJECT, "System.Title": "FSW_ADMINISTRACIÓN_Y_MONITOREO_DE_BASES_DE_DATOS", "System.State": "En Curso", "System.AssignedTo": owner, "System.IterationPath": DEMO_PROJECT },
    relations: [link("Forward", 9102), link("Forward", 9101)],
  });
  const hu = (id: number, title: string) =>
    fake.items.set(id, {
      id,
      rev: 1,
      fields: { "System.WorkItemType": "User Story", "System.TeamProject": DEMO_PROJECT, "System.Title": title, "System.State": "En Curso", "System.IterationPath": `${DEMO_PROJECT}\\Sprint 12`, "System.AreaPath": `${DEMO_PROJECT}\\Datos`, "System.AssignedTo": owner, "System.Tags": "EQUIPO DATOS; DB", "System.Parent": 9001, "System.CreatedBy": owner },
      relations: [link("Reverse", 9001)],
    });
  hu(9101, "HU_041_DB_421_SOPORTE DE BASES");
  hu(9102, "HU_042_DB_421_RESPALDOS - S12");
}
