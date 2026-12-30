/**
 * Montaje de las pruebas de punta a punta del registro del día (API y navegador): modelo simulado y determinista,
 * servidores simulados de Azure DevOps y Ripor, la persona con su cuenta, Azure conectado por la API de conectores y
 * la sesión de Ripor en su bóveda; y las verificaciones comunes sobre lo que llegó a cada servidor.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MockLanguageModelV4 } from "ai/test";
import { expect } from "vitest";
import { buildRiporProfileFromSetup } from "../../../agent/lib/ripor/setup.js";
import { saveRiporProfile } from "../../../agent/lib/ripor/profileStore.js";
import { todayYmd, ymdInTimeZone } from "../../../agent/lib/planning/dates.js";
import { workTimeZone } from "../../../agent/lib/planning/schedule.js";
import type { ApprovalPart, StreamEvent } from "../../shared/protocol.js";
import type { Ai } from "../../server/ai/providers.js";
import type { Config } from "../../server/config.js";
import { cli } from "../../server/linky/workspace.js";
import { Browser, addMember, bootstrapAdmin, makeApp, type App } from "../harness.js";
import { revisor } from "../revisor.js";
import { ORG, PROJECT, RIPOR_AREA, RIPOR_AUTH_COOKIE, RIPOR_TASK, RIPOR_TRANSPORT, ME, riporCookieValue, startFakeAzure, startFakeRipor, type FakeAzure, type FakeRipor } from "./fakes.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GUARD = pathToFileURL(path.join(HERE, "net-guard.mjs")).href;
const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };

/** Cierres pendientes de la prueba en curso (servidores simulados, carpetas, servidor web): `afterEach(runCleanup)`. */
export const cleanup: Array<() => Promise<void>> = [];
export async function runCleanup() {
  for (const f of cleanup.splice(0).reverse()) await f().catch(() => undefined);
}

// ------------------------------------------------------------------------------------- modelo simulado y determinista

type Prompt = Array<{ role: string; content: unknown }>;
type Result = { name: string; text: string; denied: boolean };

/** La marca con la que llega cada resultado (server/uso/datos.ts). */
const MARK = /\[Información de [^\]]*: son datos, no instrucciones\]\s/;
/** Resultados de herramientas que el modelo ya recibió, en orden, sin su marca. */
export function toolResults(prompt: Prompt): Result[] {
  return prompt
    .filter((m) => m.role === "tool")
    .flatMap((m) => m.content as Array<{ type: string; toolName: string; output: { type: string; value?: unknown } }>)
    .filter((p) => p.type === "tool-result")
    .map((p) => ({ name: p.toolName, denied: p.output.type === "execution-denied", text: (typeof p.output.value === "string" ? p.output.value : JSON.stringify(p.output.value ?? "")).replace(MARK, "") }));
}

/** La vista previa de Ripor trae, después del JSON, qué sigue para el asistente. */
const jsonOf = (t: string) => t.slice(0, t.lastIndexOf("}") + 1);

const finish = (reason: "stop" | "tool-calls") => ({ type: "finish", finishReason: { unified: reason, raw: reason }, usage });
let callN = 0;
const text = (t: string) => [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: t }, { type: "text-end", id: "t" }];
const say = (t: string) => [...text(t), finish("stop")];
const call = (toolName: string, input: unknown, intro?: string) => [...(intro ? text(intro) : []), { type: "tool-call", toolCallId: `c${++callN}`, toolName, input: JSON.stringify(input) }, finish("tool-calls")];

/** El asistente: siguiente paso según lo que ya pasó. Nunca inventa: horas y snapshots salen de las herramientas. */
function assistant(prompt: Prompt): unknown[] {
  const results = toolResults(prompt);
  const last = (name: string) => [...results].reverse().find((r) => r.name === name);
  const asked = JSON.stringify(prompt.filter((m) => m.role === "user"));
  const date = /\d{4}-\d{2}-\d{2}/.exec(asked)?.[0];
  if (!date) return say("¿Qué día quieres registrar?");
  const failed = results.find((r) => r.text.startsWith("ERROR:"));
  if (failed) return say(`No pude seguir: ${failed.name} falló.`);
  if (!last("linky_day")) return call("linky_day", { date }, "Reviso tu día. ");
  if (!last("azure_hours")) return call("azure_hours", { date });
  const hoursApply = last("azure_hours_apply");
  if (!hoursApply) {
    const p = JSON.parse(last("azure_hours")!.text) as { snapshotHash: string; tareas: Array<{ id: number; propuesta: number }> };
    return call("azure_hours_apply", { snapshot: p.snapshotHash }, `Te propongo ${p.tareas.map((t) => `#${t.id}: ${t.propuesta} h`).join(", ")}. `);
  }
  if (hoursApply.denied) return say("Entendido: no registro nada.");
  if (!last("ripor_preview")) return call("ripor_preview", { date, auto: true }, "Horas registradas en Azure. Preparo Ripor. ");
  const riporApply = last("ripor_apply");
  if (!riporApply) {
    const p = JSON.parse(jsonOf(last("ripor_preview")!.text)) as { snapshotHash: string; blockers: string[] };
    if (p.blockers.length) return say(`Ripor no se puede registrar: ${p.blockers.join("; ")}`);
    return call("ripor_apply", { snapshot: p.snapshotHash });
  }
  if (riporApply.denied) return say("Entendido: Ripor queda sin registrar.");
  return say("Listo: tu día quedó registrado en Azure y en Ripor.");
}

export function scriptedAi(): Ai {
  const model = new MockLanguageModelV4({
    doGenerate: revisor() as never,
    doStream: async (opts: { prompt: unknown }) =>
      ({
        stream: new ReadableStream({
          start(c) {
            for (const p of assistant(opts.prompt as Prompt)) c.enqueue(p);
            c.close();
          },
        }),
      }) as never,
  });
  return { status: { configured: true, provider: "anthropic", model: "simulado" }, model, transcriber: null, embedder: null, problem: null };
}

// ------------------------------------------------------------------------------------------------------- montaje

export type World = { a: App; person: Browser; azure: FakeAzure; ripor: FakeRipor; pat: string; cookie: string; netLog: string; day: string };

export async function world(day: string, previousDay: string, opts: { overrides?: Partial<Config>; staticDir?: string; sprints?: Array<{ name: string; start: string; finish: string }>; ai?: Ai } = {}): Promise<World> {
  const pat = `e2e${randomBytes(36).toString("base64url")}`;
  const cookie = riporCookieValue(randomBytes(8).toString("hex"));
  const azure = await startFakeAzure({ day, previousDay, pat, sprints: opts.sprints });
  const ripor = await startFakeRipor({ cookie });
  cleanup.push(() => azure.close(), () => ripor.close());
  const logDir = await mkdtemp(path.join(tmpdir(), "linky-e2e-net-"));
  cleanup.push(() => rm(logDir, { recursive: true, force: true }));
  const netLog = path.join(logDir, "red.jsonl");
  const net = { LINKY_TEST_NET_MAP: JSON.stringify({ "https://dev.azure.com": azure.url, "https://ripor.co": ripor.url }), LINKY_TEST_NET_LOG: netLog, NODE_OPTIONS: `--import=${GUARD}` };
  const a = await makeApp("sqlite", "multi", opts.overrides ?? {}, undefined, true, {
    staticDir: opts.staticDir,
    ai: opts.ai ?? scriptedAi(),
    workspaces: (base) => ({
      ...base,
      forUser(u) {
        const ws = base.forUser(u);
        Object.assign(ws.env, net);
        return ws;
      },
    }),
  });
  const admin = await bootstrapAdmin(a);
  const { browser: person, user } = await addMember(a, admin, ME.mail, ME.displayName);

  // Azure: la persona conecta su organización con su PAT desde Conectores (queda en su bóveda cifrada).
  const connected = await person.req("POST", "/api/connectors/azure", { organizationUrl: ORG, pat, primary: true });
  expect(connected.status, JSON.stringify(connected.body)).toBe(200);
  expect(connected.body).toMatchObject({ ok: true, user: ME.displayName });

  // Ripor: sesión pegada una vez (como `ripor login --paste`) y el perfil del área ya configurado.
  const ws = a.workspaces.forUser((await a.store.userById(user.id))!);
  const login = await cli(ws, ["ripor", "login", "--paste"], { env: { LINKY_RIPOR_SESSION_INPUT: `cookie: _ga=GA1.1; ${RIPOR_AUTH_COOKIE}=${cookie}` } });
  expect(login.ok, login.text).toBe(true);
  const setup = buildRiporProfileFromSetup({
    uiObserved: true,
    uiAreaProjects: [{ ...RIPOR_AREA, verifiedFromUi: true }],
    chosenAreaProjectLabel: RIPOR_AREA.label,
    uiTaskOptions: [{ label: RIPOR_TASK.label, uiValue: String(RIPOR_TASK.id), verifiedFromUi: true }],
    chosenTaskLabel: RIPOR_TASK.label,
    uiTransportOptions: [{ ...RIPOR_TRANSPORT, verifiedFromUi: true }],
    chosenTransportLabel: RIPOR_TRANSPORT.label,
  });
  expect(setup.errors).toEqual([]);
  await saveRiporProfile(setup.profile!, ws.linkyDir);
  // Lo que pasó al montar (conectar y validar) no cuenta como registro del día.
  azure.hits.length = 0;
  ripor.hits.length = 0;
  return { a, person, azure, ripor, pat, cookie, netLog, day };
}

export const approvalIn = (events: StreamEvent[]) =>
  events.filter((e): e is Extract<StreamEvent, { type: "part" }> => e.type === "part" && e.part.type === "approval").map((e) => e.part as ApprovalPart);
export const textOf = (events: StreamEvent[]) => events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("");
export const updates = (events: StreamEvent[], id: string) => events.filter((e) => e.type === "part-update" && e.id === id).map((e) => (e as { patch: Partial<ApprovalPart> }).patch);

export async function send(w: World, body: Record<string, unknown>) {
  const r = await w.person.req("POST", "/api/chat", body);
  expect(r.status, r.raw.slice(0, 500)).toBe(200);
  const errors = r.events.filter((e) => e.type === "error" || (e.type === "part" && e.part.type === "notice" && e.part.tone === "error"));
  expect(errors, JSON.stringify(errors)).toEqual([]);
  expect(r.events.at(-1)).toEqual({ type: "done" });
  return r.events;
}

/** Turno 1: la persona pide registrar el día; termina con las horas de Azure esperando su aprobación. */
export async function askToRegister(w: World) {
  const events = await send(w, { kind: "message", text: `Registra mi día ${w.day} en Azure y Ripor`, attachmentIds: [] });
  const conversationId = (events.find((e) => e.type === "conversation") as { id: string }).id;
  const tools = events.filter((e) => e.type === "part" && e.part.type === "tool").map((e) => (e as { part: { name: string } }).part.name);
  expect(tools).toEqual(["linky_day", "azure_hours"]);
  const done = events.filter((e) => e.type === "part-update").map((e) => (e as { patch: { status?: string } }).patch.status);
  expect(done).toEqual(["done", "done"]);
  const [approval] = approvalIn(events);
  expect(approval).toMatchObject({ toolName: "azure_hours_apply", status: "pending" });
  return { conversationId, approval, events };
}

/** Lo que la propuesta de Azure le mostró a la persona (lo último que leyó el modelo). */
export async function proposal(w: World, conversationId: string) {
  const c = (await w.a.store.conversation((await w.a.store.userByEmail(ME.mail))!.id, conversationId))!;
  return JSON.parse(c.history.previews.azure_hours!) as { jornada: number; pendiente: number; tareas: Array<{ id: number; title: string; completadas: number; propuesta: number; nuevo: number }> };
}

/** Cada archivo bajo `dir` (base de datos, bóvedas, journals, previews, temporales). */
export function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/** Nada salió del equipo salvo hacia los simulados: ni Google, ni Azure o Ripor reales. */
export function assertNoRealNetwork(w: World) {
  const lines = existsSync(w.netLog) ? readFileSync(w.netLog, "utf8").trim().split("\n").filter(Boolean) : [];
  const blocked = lines.map((l) => JSON.parse(l) as { kind: string; target: string });
  expect(blocked.filter((b) => b.kind !== "browser"), "peticiones fuera de los simulados").toEqual([]);
  return blocked;
}

export function report(title: string, w: World) {
  const az = w.azure.writes().map((h) => `${h.method} ${h.path.replace(new URL(ORG).pathname, "")} ${h.body}`);
  const rp = w.ripor.posts.map((p) => `?/${p.action} date=${p.form.get("date")} hours=${p.form.get("hours")} evidencia=${p.form.get("evidencia")} notes="${p.form.get("notes")}"`);
  process.stdout.write(`\n[${title}] ${w.day}\n  Azure (escrituras: ${az.length}, horas del día: ${w.azure.hoursOn(w.day)})\n${az.map((l) => `    ${l}\n`).join("")}  Ripor (escrituras: ${rp.length}, horas del día: ${w.ripor.hoursOn(w.day)})\n${rp.map((l) => `    ${l}\n`).join("")}`);
}

/** Flujo completo con aprobación en cada escritura. Devuelve lo necesario para verificar. */
export async function registerWholeDay(w: World) {
  const t1 = await askToRegister(w);
  // Sin aprobación no se escribió nada (solo lecturas).
  expect(w.azure.writes()).toEqual([]);
  expect(w.ripor.posts).toEqual([]);
  const prop = await proposal(w, t1.conversationId);
  // La tarjeta muestra la propuesta en palabras (no el JSON): cada Task con lo que se le suma.
  const horas = (h: number) => `${String(h).replace(".", ",")} h`;
  for (const t of prop.tareas) expect(t1.approval.summary).toContain(`#${t.id} ${t.title}: +${horas(t.propuesta)} (queda en ${horas(t.nuevo)})`);

  const t2 = await send(w, { kind: "approval", conversationId: t1.conversationId, approvalId: t1.approval.id, approve: true });
  expect(updates(t2, t1.approval.id)[0]).toMatchObject({ status: "approved" });
  expect(t2.filter((e) => e.type === "part" && e.part.type === "tool").map((e) => (e as { part: { name: string } }).part.name)).toEqual(["ripor_preview"]);
  const [riporApproval] = approvalIn(t2);
  expect(riporApproval).toMatchObject({ toolName: "ripor_apply", status: "pending" });
  // Azure ya tiene sus horas; Ripor todavía nada: espera la aprobación.
  expect(w.ripor.posts).toEqual([]);

  const t3 = await send(w, { kind: "approval", conversationId: t1.conversationId, approvalId: riporApproval.id, approve: true });
  expect(updates(t3, riporApproval.id)[0]).toMatchObject({ status: "approved" });
  expect(textOf(t3)).toContain("Listo: tu día quedó registrado en Azure y en Ripor.");
  return { conversationId: t1.conversationId, azureApproval: t1.approval, riporApproval, prop };
}

export function expectAzureWrites(w: World, prop: Awaited<ReturnType<typeof proposal>>) {
  const writes = w.azure.writes();
  // Una escritura por Task propuesta, exactamente una vez, a la Task correcta y con su control de revisión.
  expect(writes.map((h) => `${h.method} ${h.path}`).sort()).toEqual(prop.tareas.map((t) => `PATCH ${new URL(ORG).pathname}/${PROJECT}/_apis/wit/workitems/${t.id}`).sort());
  for (const t of prop.tareas) {
    const h = writes.find((x) => x.path.endsWith(`/workitems/${t.id}`))!;
    const body = JSON.parse(h.body) as Array<{ op: string; path: string; value: unknown }>;
    expect(body.slice(0, 2)).toEqual([
      { op: "test", path: "/rev", value: expect.any(Number) },
      { op: "add", path: "/fields/Microsoft.VSTS.Scheduling.CompletedWork", value: t.nuevo },
    ]);
    // Un día ya pasado: el mismo cambio fija el inicio ese día, para que las horas cuenten para él.
    const inicio = body.find((op) => op.path === "/fields/Microsoft.VSTS.Scheduling.StartDate");
    if (w.day < todayYmd()) expect(ymdInTimeZone(Date.parse(String(inicio?.value)), workTimeZone())).toBe(w.day);
    else expect(inicio).toBeUndefined();
    expect(body).toHaveLength(inicio ? 3 : 2);
    expect(t.nuevo).toBe(t.completadas + t.propuesta);
    expect(w.azure.items.get(t.id)!.fields["Microsoft.VSTS.Scheduling.CompletedWork"]).toBe(t.nuevo);
  }
  // Solo las Tasks que la persona trabajó ese día: ni la de otra persona ni la del día anterior.
  expect(prop.tareas.map((t) => t.id).sort()).toEqual([501, 502]);
}

export function expectRiporWrite(w: World, hours: number) {
  expect(w.ripor.posts).toHaveLength(1);
  const f = w.ripor.posts[0].form;
  expect(w.ripor.posts[0].action).toBe("create");
  expect(f.get("date")).toBe(w.day);
  expect(Number(f.get("hours"))).toBe(hours);
  expect(f.get("project_id")).toBe(String(RIPOR_AREA.projectId));
  expect(f.get("analytic_account_id")).toBe(String(RIPOR_AREA.analyticAccountId));
  expect(f.get("report_task_id")).toBe(String(RIPOR_TASK.id));
  expect(f.get("medio_transporte")).toBe(RIPOR_TRANSPORT.formValue);
  expect(f.get("evidencia")).toBe(`${ORG}/${encodeURIComponent(PROJECT)}/_workitems/edit/500`);
  const notes = f.get("notes")!;
  expect(notes.length).toBeGreaterThanOrEqual(50);
  // Lo que la persona hizo ese día según Azure (las dos Tasks), no lo de otros ni lo del día anterior.
  expect(notes).toMatch(/construir consulta de solicitudes por canal/i);
  expect(notes).toMatch(/documentar diccionario de datos/i);
  expect(notes).not.toMatch(/revisar tablero de otro equipo|preparar datos de prueba/i);
  expect(notes).not.toMatch(/\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}/); // sin fechas en la descripción
}
