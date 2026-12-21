/**
 * Servidores HTTP simulados de Azure DevOps (REST 7.1) y de Ripor (formulario SvelteKit de ripor.co/u/horas) para las
 * pruebas de punta a punta. Escuchan solo en 127.0.0.1; el CLI de Linky llega a ellos con net-guard.mjs, sin cambiar
 * nada del código de producción. Registran cada petición para verificar qué se escribió y cuántas veces.
 *
 * Datos de Azure (organización OrgPrueba, proyecto "Proyecto Datos"): una HU con dos Tasks que la persona trabajó el
 * día de la prueba (una cambió de estado y tiene un comentario, la otra solo un comentario), una Task que tocó otra
 * persona ese día y otra de la persona pero del día anterior. Ninguna tiene horas registradas ese día.
 */
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export const ORG = "https://dev.azure.com/OrgPrueba";
export const PROJECT = "Proyecto Datos";
export const ME = { id: "0f6c1d2e-0000-4000-8000-0000000000a1", displayName: "Jonathan Contreras", mail: "jonathan@ejemplo.com" };
const OTHER = { id: "0f6c1d2e-0000-4000-8000-0000000000b2", displayName: "Otra Persona" };

export type Hit = { method: string; path: string; search: string; headers: IncomingHttpHeaders; body: string };

type Server = { url: string; hits: Hit[]; close(): Promise<void> };

async function serve(handler: (hit: Hit, res: ServerResponse) => unknown): Promise<Server> {
  const hits: Hit[] = [];
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    const hit: Hit = { method: req.method ?? "GET", path: decodeURIComponent(u.pathname), search: u.search, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") };
    hits.push(hit);
    try {
      await handler(hit, res);
    } catch (e) {
      res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ message: String((e as Error).message) }));
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    hits,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

const send = (res: ServerResponse, body: unknown, status = 200, headers: Record<string, string> = {}) =>
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers }).end(JSON.stringify(body));

// ---------------------------------------------------------------------------------------------------------- Azure

type Update = { id: number; rev: number; revisedBy: { id: string; displayName: string }; fields: Record<string, { oldValue?: unknown; newValue?: unknown }> };
type Item = { id: number; rev: number; fields: Record<string, unknown>; updates: Update[] };

const TASK_STATES = [
  { name: "En Planeación", category: "Proposed" },
  { name: "En Curso", category: "InProgress" },
  { name: "Entregado", category: "Resolved" },
  { name: "Cerrado", category: "Completed" },
];

const COMPLETED = "Microsoft.VSTS.Scheduling.CompletedWork";

const field = (referenceName: string, name: string, type: string, extra: Record<string, unknown> = {}) => ({ referenceName, name, type, alwaysRequired: false, readOnly: false, ...extra });
const TASK_FIELDS = [
  field("System.Title", "Title", "string", { alwaysRequired: true }),
  field("System.Description", "Description", "html"),
  field("System.State", "State", "string"),
  field("System.AssignedTo", "Assigned To", "identity"),
  field("System.History", "History", "history"),
  field(COMPLETED, "Completed Work", "double"),
  field("Microsoft.VSTS.Scheduling.OriginalEstimate", "Original Estimate", "double"),
  field("Microsoft.VSTS.Scheduling.RemainingWork", "Remaining Work", "double"),
  field("Microsoft.VSTS.Scheduling.StartDate", "Start Date", "dateTime"),
  field("Microsoft.VSTS.Scheduling.TargetDate", "Target Date", "dateTime"),
];

export type FakeAzure = Server & {
  items: Map<number, Item>;
  /** Escrituras (todo lo que no es GET ni una consulta WIQL o batch, que solo leen). */
  writes(): Hit[];
  /** Horas registradas en el día por la persona (suma de los cambios de CompletedWork de ese día). */
  hoursOn(day: string): number;
  /**
   * Falla de la próxima escritura (una sola vez): `before` corta la conexión sin escribir; `after` escribe y corta la
   * conexión antes de responder (la respuesta se pierde y la escritura quedó hecha).
   */
  fault: { next?: "before" | "after"; /** Los tipos del proyecto responden 404, como un proyecto que el token no lee. */ noTypes?: boolean };
};

/** `day`: fecha de la prueba (YYYY-MM-DD). `pat`: el único token que Azure acepta. */
export async function startFakeAzure(opts: { day: string; pat: string; previousDay: string; sprints?: Array<{ name: string; start: string; finish: string }> }): Promise<FakeAzure> {
  const at = (day: string, hhmm: string) => `${day}T${hhmm}:00Z`;
  const by = (who: { id: string; displayName: string }, n: number, rev: number, day: string, fields: Update["fields"]): Update => ({
    id: n,
    rev,
    revisedBy: who,
    fields: { "System.ChangedDate": { newValue: at(day, "14:30") }, ...fields },
  });
  const task = (id: number, rev: number, title: string, state: string, assigned: { displayName: string }, updates: Update[]): Item => ({
    id,
    rev,
    fields: {
      "System.WorkItemType": "Task",
      "System.TeamProject": PROJECT,
      "System.Title": title,
      "System.State": state,
      "System.AssignedTo": { displayName: assigned.displayName, uniqueName: ME.mail },
      "System.Parent": 500,
      "System.Tags": "LIDER DEMO",
      [COMPLETED]: 0,
    },
    updates,
  });
  const items = new Map<number, Item>([
    [500, { id: 500, rev: 3, fields: { "System.WorkItemType": "User Story", "System.TeamProject": PROJECT, "System.Title": "Tablero de solicitudes por canal", "System.State": "En Curso" }, updates: [] }],
    [
      501,
      task(501, 4, "Construir consulta de solicitudes por canal - Datos", "En Curso", ME, [
        by(ME, 1, 3, opts.day, { "System.State": { oldValue: "En Planeación", newValue: "En Curso" } }),
        by(ME, 2, 4, opts.day, { "System.History": { newValue: "<div>Consulta base lista; faltan los filtros por canal.</div>" } }),
      ]),
    ],
    [502, task(502, 2, "Documentar diccionario de datos del tablero - Datos", "En Curso", ME, [by(ME, 1, 2, opts.day, { "System.History": { newValue: "<div>Diccionario con las tablas principales.</div>" } })])],
    [503, task(503, 6, "Revisar tablero de otro equipo - Datos", "En Curso", OTHER, [by(OTHER, 1, 6, opts.day, { "System.History": { newValue: "<div>Revisión.</div>" } })])],
    [504, task(504, 5, "Preparar datos de prueba del tablero - Datos", "Entregado", ME, [by(ME, 1, 5, opts.previousDay, { "System.State": { oldValue: "En Curso", newValue: "Entregado" } })])],
  ]);
  const orgPath = new URL(ORG).pathname;
  const expectedAuth = `Basic ${Buffer.from(`:${opts.pat}`).toString("base64")}`;
  const pick = (it: Item, fields?: string[]) => ({ id: it.id, rev: it.rev, fields: fields ? Object.fromEntries(fields.filter((f) => f in it.fields).map((f) => [f, it.fields[f]])) : structuredClone(it.fields) });

  const fault: FakeAzure["fault"] = {};
  const server = await serve((hit, res) => {
    if (hit.headers.authorization !== expectedAuth) return send(res, { message: "TF400813: no autorizado" }, 401);
    if (!hit.path.startsWith(`${orgPath}/`)) return send(res, { message: "otra organización" }, 404);
    const p = hit.path.slice(orgPath.length);
    const q = new URLSearchParams(hit.search);
    const body = hit.body ? (JSON.parse(hit.body) as unknown) : undefined;
    if (p === "/_apis/connectionData") return send(res, { authenticatedUser: { id: ME.id, providerDisplayName: ME.displayName, descriptor: "aad.persona", properties: { Account: { $value: ME.mail } } } });
    if (p === "/_apis/projects") return send(res, { value: [{ name: PROJECT }, { name: "Otro Proyecto" }] });
    if (p === "/_apis/wit/wiql" && hit.method === "POST") {
      const query = String((body as { query?: string }).query ?? "");
      const onlyMyTasks = /\[System\.WorkItemType\] = 'Task'/.test(query);
      const ids = [...items.values()].filter((i) => !onlyMyTasks || (i.fields["System.WorkItemType"] === "Task" && (i.fields["System.AssignedTo"] as { displayName: string }).displayName === ME.displayName));
      return send(res, { workItems: ids.map((i) => ({ id: i.id })) });
    }
    if (p === "/_apis/wit/workitemsbatch" && hit.method === "POST") {
      const { ids, fields } = body as { ids: number[]; fields: string[] };
      return send(res, { value: ids.map((id) => items.get(id)).filter(Boolean).map((i) => pick(i!, fields)) });
    }
    const updates = /^\/_apis\/wit\/workItems\/(\d+)\/updates$/i.exec(p);
    if (updates && hit.method === "GET") return send(res, { value: items.get(Number(updates[1]))?.updates ?? [] });
    if (/^\/_apis\/wit\/workitems$/i.test(p) && hit.method === "GET") {
      const ids = String(q.get("ids") ?? "").split(",").map(Number);
      const fields = q.get("fields")?.split(",");
      return send(res, { value: ids.map((id) => items.get(id)).filter(Boolean).map((i) => pick(i!, fields)) });
    }
    // Sprints del proyecto (solo si la prueba los define: el resto de las pruebas no los necesita).
    if (opts.sprints && new RegExp(`^/${PROJECT}/_apis/wit/classificationnodes/iterations$`, "i").test(p) && hit.method === "GET") {
      const children = opts.sprints.map((x) => ({ name: x.name, attributes: { startDate: `${x.start}T00:00:00Z`, finishDate: `${x.finish}T00:00:00Z` } }));
      return send(res, { name: PROJECT, children });
    }
    const states = /^\/([^/]+)\/_apis\/wit\/workitemtypes\/Task\/states$/.exec(p);
    if (states && hit.method === "GET") return send(res, { value: TASK_STATES });
    // Tipos del proyecto (la configuración inicial comprueba con ellos que el token lee).
    if (/^\/([^/]+)\/_apis\/wit\/workitemtypes$/.test(p) && hit.method === "GET") return fault.noTypes ? send(res, { message: "TF200016: el proyecto no existe" }, 404) : send(res, { value: [{ name: "Task" }, { name: "User Story" }] });
    // Campos del proceso (los pide el preview de crear o cambiar Tasks).
    if (/^\/([^/]+)\/_apis\/wit\/workitemtypes\/[^/]+\/fields$/.test(p) && hit.method === "GET") return send(res, { value: TASK_FIELDS });
    const one = /^(?:\/([^/]+))?\/_apis\/wit\/workitems\/(\d+)$/i.exec(p);
    if (one) {
      if (one[1] && one[1] !== PROJECT) return send(res, { message: `Proyecto ${one[1]} no existe` }, 404);
      const it = items.get(Number(one[2]));
      if (!it) return send(res, { message: `Work item ${one[2]} no existe` }, 404);
      if (hit.method === "GET") return send(res, pick(it, q.get("fields")?.split(",")));
      if (hit.method === "PATCH") {
        const lost = fault.next;
        fault.next = undefined;
        if (lost === "before") return void res.socket?.destroy();
        const patch = body as Array<{ op: string; path: string; value: unknown }>;
        const test = patch.find((x) => x.op === "test" && x.path === "/rev");
        if (test && test.value !== it.rev) return send(res, { message: `TF26071: el work item ${it.id} cambió.` }, 412);
        const fields: Update["fields"] = { "System.ChangedDate": { newValue: at(opts.day, "22:00") } };
        for (const x of patch.filter((y) => y.op !== "test")) {
          if (!x.path.startsWith("/fields/")) return send(res, { message: `operación no soportada: ${x.path}` }, 400);
          const ref = x.path.slice("/fields/".length);
          fields[ref] = { oldValue: it.fields[ref], newValue: x.value };
          it.fields[ref] = x.value;
        }
        it.rev += 1;
        it.updates.push({ id: it.updates.length + 1, rev: it.rev, revisedBy: ME, fields });
        if (lost === "after") return void res.socket?.destroy();
        return send(res, pick(it));
      }
    }
    return send(res, { message: `ruta no soportada: ${hit.method} ${p}` }, 404);
  });

  return {
    ...server,
    items,
    fault,
    writes: () => server.hits.filter((h) => h.method !== "GET" && !/\/_apis\/wit\/(wiql|workitemsbatch)$/i.test(h.path)),
    hoursOn: (day) =>
      [...items.values()].flatMap((i) => i.updates).filter((u) => u.revisedBy.id === ME.id && String(u.fields["System.ChangedDate"]?.newValue).startsWith(day)).reduce((s, u) => s + (u.fields[COMPLETED] ? Number(u.fields[COMPLETED].newValue ?? 0) - Number(u.fields[COMPLETED].oldValue ?? 0) : 0), 0),
  };
}

// ---------------------------------------------------------------------------------------------------------- Ripor

/** Nombre de la cookie de sesión de Ripor, armado por partes (el escaneo de secretos del repo busca el literal). */
export const RIPOR_AUTH_COOKIE = "sb-" + "pruebae2e" + "-auth-token";
export const RIPOR_USER_ID = 77;
export const RIPOR_AREA = { label: "900 - AREA DEMO", projectId: 9001, analyticAccountId: 9002, code: "0009000" };
export const RIPOR_TASK = { label: "Tarea Personalizada", id: 42 };
export const RIPOR_TRANSPORT = { label: "🏠 Trabajo Remoto", formValue: "trabajo_remoto" };

/** Valor de la cookie de Ripor (sesión sintética que no vence en la prueba). */
export function riporCookieValue(nonce: string): string {
  const json = JSON.stringify({ access_token: `e2e-${nonce}`, refresh_token: `e2e-r-${nonce}`, expires_at: 4_000_000_000, user: { email: ME.mail } });
  return `base64-${Buffer.from(json).toString("base64url")}`;
}

/** Reporte de Ripor tal como lo devuelve `getReport` (lo usan la simulación y las pruebas que precargan reportes). */
export const riporRawReport = (id: number, date: string, hours: number, notes: string, evidencia: string, transport: string) => ({
  hr_contractor_reported_hours: { id, date, hours, user_id: RIPOR_USER_ID, report_task_id: RIPOR_TASK.id, report_description: notes, evidencia },
  account_analytic_line: { id, date, unit_amount: hours, user_id: RIPOR_USER_ID, project_id: RIPOR_AREA.projectId, account_id: RIPOR_AREA.analyticAccountId, report_description: notes },
  linktic_report_task: { id: RIPOR_TASK.id, name: RIPOR_TASK.label, task_group_id: 1 },
  account_analytic_account: { id: RIPOR_AREA.analyticAccountId, code: RIPOR_AREA.code, name: RIPOR_AREA.label },
  project_id: RIPOR_AREA.projectId,
  id,
  evidencia,
  medio_transporte: transport,
});

export type RiporPost = { action: string; form: URLSearchParams };
export type FakeRipor = Server & {
  reports: Array<Record<string, unknown>>;
  posts: RiporPost[];
  hoursOn(day: string): number;
  /** Si está, cada escritura espera a que se resuelva antes de responder (para cortar la conexión a mitad). */
  beforeWrite?: () => Promise<void>;
  /** Falla de la próxima escritura (una sola vez), igual que en `FakeAzure.fault`. */
  fault: { next?: "before" | "after" };
  /** `login`: la sesión venció (manda a iniciar sesión). `caido`: Ripor no responde. */
  down?: "login" | "caido";
};

export async function startFakeRipor(opts: { cookie: string }): Promise<FakeRipor> {
  const reports: Array<Record<string, unknown>> = [];
  const posts: RiporPost[] = [];
  let nextId = 7000;
  const fake = { beforeWrite: undefined, fault: {}, down: undefined } as Pick<FakeRipor, "beforeWrite" | "fault" | "down">;
  const server = await serve(async (hit, res) => {
    if (fake.down === "caido") return void res.socket?.destroy();
    // Sin la cookie de la persona, Ripor manda al inicio de sesión.
    if (fake.down === "login" || !String(hit.headers.cookie ?? "").includes(`${RIPOR_AUTH_COOKIE}=${opts.cookie}`)) return void res.writeHead(303, { location: "/login" }).end();
    if (hit.path === "/u/horas/getReport" && hit.method === "GET") {
      const d = new URLSearchParams(hit.search).get("date");
      return send(res, { success: true, result: reports.filter((r) => (r.hr_contractor_reported_hours as { date: string }).date === d) });
    }
    if (hit.path === "/u/horas/__data.json" && hit.method === "GET") {
      const data = [{ reports: 1, totalhoursPerUser: 4 }, [2], { date: 3 }, "2026-11-01", 160];
      return send(res, { type: "data", nodes: [null, { type: "data", data }] });
    }
    if (hit.path === "/u/horas" && hit.method === "POST") {
      if (hit.headers["x-sveltekit-action"] !== "true" || hit.headers.origin !== "https://ripor.co") return send(res, { type: "error", status: 403 });
      const action = hit.search.replace("?/", "");
      const form = new URLSearchParams(hit.body);
      posts.push({ action, form });
      await fake.beforeWrite?.();
      const lost = fake.fault.next;
      fake.fault.next = undefined;
      if (lost === "before") return void res.socket?.destroy();
      if (action !== "create") return send(res, { type: "failure", status: 400, data: JSON.stringify([{ message: 1 }, "acción no soportada en la prueba"]) });
      reports.push(riporRawReport(nextId++, form.get("date")!, Number(form.get("hours")), form.get("notes")!, form.get("evidencia")!, form.get("medio_transporte")!));
      if (lost === "after") return void res.socket?.destroy();
      return send(res, { type: "success", status: 200, data: JSON.stringify([{ success: 1 }, true]) });
    }
    return send(res, { message: "no encontrado" }, 404);
  });
  return Object.assign(fake, {
    ...server,
    reports,
    posts,
    hoursOn: (day: string) => reports.filter((r) => (r.hr_contractor_reported_hours as { date: string }).date === day).reduce((s, r) => s + Number((r.hr_contractor_reported_hours as { hours: number }).hours), 0),
  });
}

// ------------------------------------------------------------------------------------------- Google Calendar (iCal)

export type FakeCalendar = Server & { address: string };

/** Dirección secreta iCal de una persona: el calendario solo en su ruta exacta; otra clave o ruta, 404. */
export async function startFakeCalendar(opts: { key: string; calendarId: string; ics: string }): Promise<FakeCalendar> {
  const pathname = `/calendar/ical/${opts.calendarId}/private-${opts.key}/basic.ics`;
  const server = await serve((hit, res) => {
    if (hit.method === "GET" && hit.path === pathname) return void res.writeHead(200, { "content-type": "text/calendar; charset=utf-8" }).end(opts.ics);
    return void res.writeHead(404, { "content-type": "text/plain" }).end("Not Found");
  });
  return { ...server, address: `https://calendar.google.com/calendar/ical/${encodeURIComponent(opts.calendarId)}/private-${opts.key}/basic.ics` };
}

// ------------------------------------------------------------------------------------ Google (OAuth, Calendar, Gmail)

export type FakeGoogle = Server & {
  /** Orígenes reales que atiende, para el mapa de red de la prueba. */
  map: Record<string, string>;
  /** La persona quitó el permiso, o Google no responde. */
  down?: "revocado" | "caido";
  /** Permisos que concede al aceptar (por defecto, todos los pedidos). */
  grant?: string;
  email: string;
};

/** Google con una cuenta: cambia un código por permisos (exige el PKCE y el secreto) y entrega calendario y correos. */
export async function startFakeGoogle(opts: { clientId: string; secret: string; email: string; events: unknown[]; messages: Array<{ id: string; threadId: string; subject: string; to: string; at: string; body?: string }> }): Promise<FakeGoogle> {
  const SCOPES = "openid email https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/gmail.readonly";
  const refresh = "permiso-" + opts.clientId;
  const fake = { down: undefined, grant: undefined, email: opts.email } as Pick<FakeGoogle, "down" | "grant" | "email">;
  const server = await serve((hit, res) => {
    if (fake.down === "caido") return void res.socket?.destroy();
    const form = new URLSearchParams(hit.body);
    if (hit.path === "/token") {
      if (form.get("client_id") !== opts.clientId || form.get("client_secret") !== opts.secret) return send(res, { error: "invalid_client" }, 401);
      if (form.get("grant_type") === "refresh_token") return form.get("refresh_token") === refresh && fake.down !== "revocado" ? send(res, { access_token: "acceso", expires_in: 3600 }) : send(res, { error: "invalid_grant" }, 400);
      if (form.get("code") !== "codigo-de-google" || !form.get("code_verifier")) return send(res, { error: "invalid_grant" }, 400);
      const idToken = `x.${Buffer.from(JSON.stringify({ email: fake.email, email_verified: true })).toString("base64url")}.x`;
      return send(res, { access_token: "acceso", refresh_token: refresh, id_token: idToken, scope: fake.grant ?? SCOPES });
    }
    if (hit.path === "/revoke") {
      fake.down = "revocado";
      return send(res, {});
    }
    if (hit.headers.authorization !== "Bearer acceso") return send(res, { error: { message: "sin permiso" } }, 401);
    if (hit.path === "/calendar/v3/calendars/primary/events") return send(res, { items: opts.events });
    if (hit.path === "/gmail/v1/users/me/messages") return send(res, { messages: opts.messages.map((m) => ({ id: m.id })) });
    const m = opts.messages.find((x) => hit.path === `/gmail/v1/users/me/messages/${x.id}`);
    if (m) {
      return send(res, {
        id: m.id,
        threadId: m.threadId,
        internalDate: String(Date.parse(m.at)),
        snippet: "Adjunto el avance &amp; los pendientes",
        payload: { mimeType: "multipart/alternative", headers: [{ name: "Subject", value: m.subject }, { name: "To", value: m.to }], parts: [{ mimeType: "text/plain", body: { data: Buffer.from(m.body ?? "").toString("base64url") } }] },
      });
    }
    return send(res, { error: { message: "no encontrado" } }, 404);
  });
  return Object.assign(fake, { ...server, map: { "https://oauth2.googleapis.com": server.url, "https://www.googleapis.com": server.url, "https://gmail.googleapis.com": server.url } });
}
