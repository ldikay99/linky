/**
 * Prueba real corta con Claude (no es parte de las pruebas: gasta créditos). Repite pedidos de varios pasos con Azure y Ripor
 * simulados y Google bloqueado (el montaje de las pruebas de punta a punta, tests/e2e/day.ts) y cuenta, por petición a
 * Anthropic: si fue rechazada, si cambiaron las herramientas o las instrucciones de arriba, y cuánta caché se escribió y leyó.
 *
 *   LINKY_REAL_ANTHROPIC_KEY_FILE=ruta/anthropic.key LINKY_REAL_RUNS=5 LINKY_REAL_MAX_USD=1 \
 *     npx vitest run --config tests/real/vitest.config.ts
 *
 * El reloj del servidor queda en un viernes (LINKY_REAL_NOW) para que «ayer» tenga trabajo. Con LINKY_REAL_ENFORCE=1 cada llamada
 * pide la revisión estricta del razonamiento, como en las cuentas donde Anthropic la exige; LINKY_REAL_EFFORT cambia el esfuerzo. La llave se lee del archivo y no se
 * imprime. Se detiene al pasar LINKY_REAL_MAX_USD (precios de claude-sonnet-5-5).
 */
import { appendFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createAnthropic } from "@ai-sdk/anthropic";
import { afterEach, expect, it, vi } from "vitest";
import type { StreamEvent } from "../../shared/protocol.js";
import { effortFor, withEffort, type Effort } from "../../server/ai/claude.js";
import type { Ai } from "../../server/ai/providers.js";
import { runCleanup, world } from "../e2e/day.js";
import { closeTestStores } from "../stores.js";

const MODEL = process.env.LINKY_REAL_MODEL ?? "claude-sonnet-5-5";
const RUNS = Number(process.env.LINKY_REAL_RUNS ?? 5);
const MAX_USD = Number(process.env.LINKY_REAL_MAX_USD ?? 1);
const ONLY = process.env.LINKY_REAL_CASES?.split(",");
/** US$ por millón de tokens: entrada, escritura de caché (5 min), lectura de caché, salida. */
const PRICE = { input: 2, write: 2.5, read: 0.1, output: 10 };

const CASES: Array<{ name: string; turns: string[]; runs?: number }> = [
  { name: "ayer", turns: ["Arregla lo de ayer"] },
  { name: "task", turns: ["Créame una Task bajo la HU 500"] },
  { name: "abre", turns: ["Muéstrame el tablero del sprint y dime qué días del mes me faltan en Ripor"], runs: Math.min(RUNS, 3) },
  { name: "dos-turnos", turns: ["¿Qué hice ayer?", "Ahora muéstrame el tablero del sprint"], runs: Math.min(RUNS, 3) },
];

type Usage = { input: number; write: number; read: number; output: number };
type Req = { case: string; run: number; stream: boolean; status: number; tools: string; nTools: number; shown: number; system: string; msgs: number; drop: boolean; think: number; thought?: number; usage?: Usage; error?: string };

const reqs: Req[] = [];
/** El informe va a la salida y, con LINKY_REAL_REPORT, también a ese archivo. */
const say = (line: string) => {
  process.stdout.write(`${line}\n`);
  if (process.env.LINKY_REAL_REPORT) appendFileSync(process.env.LINKY_REAL_REPORT, `${line}\n`);
};
let label = { case: "", run: 0 };
const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 8);
const cost = (u: Usage) => (u.input * PRICE.input + u.write * PRICE.write + u.read * PRICE.read + u.output * PRICE.output) / 1e6;
const spent = () => reqs.reduce((n, r) => n + (r.usage ? cost(r.usage) : 0), 0);

function usageOfSse(text: string, r: Req): Usage {
  const u: Usage = { input: 0, write: 0, read: 0, output: 0 };
  r.thought = 0;
  for (const line of text.split("\n")) {
    if (!line.startsWith("data: ")) continue;
    const d = JSON.parse(line.slice(6)) as { type: string; message?: { usage?: Record<string, number> }; usage?: Record<string, number>; content_block?: { type?: string } };
    if (d.type === "content_block_start" && d.content_block?.type === "thinking") r.thought++;
    const x = d.type === "message_start" ? d.message?.usage : d.type === "message_delta" ? d.usage : undefined;
    if (!x) continue;
    if (x.input_tokens != null) u.input = x.input_tokens;
    if (x.cache_creation_input_tokens != null) u.write = x.cache_creation_input_tokens;
    if (x.cache_read_input_tokens != null) u.read = x.cache_read_input_tokens;
    if (x.output_tokens != null) u.output = x.output_tokens;
  }
  return u;
}

const pending: Array<Promise<void>> = [];
const recorder = (async (url: RequestInfo | URL, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body)) as { stream?: boolean; tools?: Array<{ name: string; defer_loading?: boolean }>; system?: unknown; messages: unknown[]; thinking?: { type?: string; block_binding?: unknown } };
  // LINKY_REAL_ENFORCE=1: la revisión del razonamiento como en las cuentas donde Anthropic la exige (un 400 si no calza).
  if (process.env.LINKY_REAL_ENFORCE === "1" && body.stream && !body.thinking?.block_binding) {
    body.thinking = { type: "adaptive", block_binding: { prefix_mismatch_behavior: "error" } };
    const headers = new Headers(init?.headers);
    headers.set("anthropic-beta", [headers.get("anthropic-beta"), "thinking-binding-controls-2026-08-01"].filter(Boolean).join(","));
    init = { ...init, headers, body: JSON.stringify(body) };
  }
  const r: Req = { ...label, stream: Boolean(body.stream), status: 0, tools: hash(JSON.stringify(body.tools ?? [])), nTools: body.tools?.length ?? 0, shown: body.tools?.filter((t) => !t.defer_loading).length ?? 0, system: hash(JSON.stringify(body.system ?? [])), msgs: body.messages.length, think: JSON.stringify(body.messages).split('"type":"thinking"').length - 1, drop: JSON.stringify(body.thinking?.block_binding ?? "").includes("drop_block") };
  reqs.push(r);
  const res = await fetch(url, init);
  r.status = res.status;
  if (!res.ok) r.error = (await res.clone().text()).replace(/\s+/g, " ").slice(0, 240);
  else if (body.stream) pending.push(res.clone().text().then((t) => void (r.usage = usageOfSse(t, r))));
  else pending.push(res.clone().json().then((j: { usage?: Record<string, number> }) => void (r.usage = { input: j.usage?.input_tokens ?? 0, write: j.usage?.cache_creation_input_tokens ?? 0, read: j.usage?.cache_read_input_tokens ?? 0, output: j.usage?.output_tokens ?? 0 })));
  return res;
}) as typeof fetch;

function realAi(): Ai {
  const apiKey = readFileSync(process.env.LINKY_REAL_ANTHROPIC_KEY_FILE!, "utf8").trim();
  const effort = (process.env.LINKY_REAL_EFFORT as Effort | undefined) ?? effortFor(MODEL);
  const model = withEffort(createAnthropic({ apiKey, fetch: recorder })(MODEL), effort);
  return { status: { configured: true, provider: "anthropic", model: MODEL }, model, transcriber: null, embedder: null, problem: null };
}

afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});

it("pedidos de varios pasos con Claude real", { timeout: 3_600_000 }, async () => {
  expect(process.env.LINKY_REAL_ANTHROPIC_KEY_FILE, "falta LINKY_REAL_ANTHROPIC_KEY_FILE").toBeTruthy();
  const ai = realAi();
  // Un viernes: «ayer» es un jueves con trabajo en el Azure simulado (el reloj sigue andando; los temporizadores son los reales).
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(process.env.LINKY_REAL_NOW ?? "2026-12-18T15:00:00Z"), shouldAdvanceTime: true });
  const results: Array<{ case: string; run: number; failed: boolean; tools: string[]; text: string }> = [];
  outer: for (const c of CASES.filter((x) => !ONLY || ONLY.includes(x.name))) {
    for (let run = 1; run <= (c.runs ?? RUNS); run++) {
      if (spent() > MAX_USD) break outer;
      label = { case: c.name, run };
      let conversationId: string | undefined;
      let failed = false;
      const tools: string[] = [];
      let text = "";
      // Si el montaje mismo falla, la corrida cuenta como fallida y se sigue con la próxima.
      const w = await world("2026-12-17", "2026-12-16", { ai }).catch((e: unknown) => void (text = `montaje: ${String(e).slice(0, 120)}`));
      if (!w) failed = true;
      for (const t of w ? c.turns : []) {
        const r = await w.person.req("POST", "/api/chat", { kind: "message", text: t, attachmentIds: [], ...(conversationId ? { conversationId } : {}) });
        const events = r.events as StreamEvent[];
        conversationId ??= (events.find((e) => e.type === "conversation") as { id: string } | undefined)?.id;
        failed ||= r.status !== 200 || events.some((e) => e.type === "error" || (e.type === "part" && e.part.type === "notice" && e.part.tone === "error"));
        tools.push(...events.flatMap((e) => (e.type === "part" && (e.part.type === "tool" || e.part.type === "approval") ? [e.part.type === "tool" ? e.part.name : `permiso:${e.part.toolName}`] : [])));
        text = events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("").slice(0, 160);
      }
      await Promise.all(pending.splice(0));
      results.push({ case: c.name, run, failed, tools, text });
      await runCleanup();
    }
  }
  await Promise.all(pending.splice(0));

  // ------------------------------------------------------------------------------------------------ informe
  const chat = reqs.filter((r) => r.stream);
  say("\nPor petición del chat (caso#corrida: estado, herramientas enviadas/a la vista, huella de tools y system, mensajes, caché escrita/leída, entrada, salida)");
  for (const r of chat) say(`${r.case}#${r.run} ${r.status}${r.drop ? " drop" : ""} razonamiento=${r.think}→${r.thought ?? "-"} tools=${r.nTools}/${r.shown} ${r.tools} sys=${r.system} msgs=${r.msgs} w=${r.usage?.write ?? "-"} r=${r.usage?.read ?? "-"} in=${r.usage?.input ?? "-"} out=${r.usage?.output ?? "-"}${r.error ? ` ERROR ${r.error}` : ""}`);
  say("\nCorridas");
  for (const x of results) say(`${x.failed ? "FALLÓ" : "bien "} ${x.case}#${x.run}: ${x.tools.join(", ")} | ${x.text.replace(/\s+/g, " ")}`);
  const byCase = new Map<string, Req[]>();
  for (const r of chat) byCase.set(r.case, [...(byCase.get(r.case) ?? []), r]);
  say("\nResumen por caso");
  for (const [name, rs] of byCase) {
    const runs = results.filter((x) => x.case === name);
    const ok = rs.filter((r) => r.usage);
    const changed = rs.filter((r, i) => i > 0 && rs[i - 1].run === r.run && (rs[i - 1].tools !== r.tools || rs[i - 1].system !== r.system)).length;
    const avg = (f: (u: Usage) => number) => Math.round(ok.reduce((n, r) => n + f(r.usage!), 0) / Math.max(1, ok.length));
    say(`${name}: corridas ${runs.length}, fallidas ${runs.filter((x) => x.failed).length}, peticiones ${rs.length}, rechazadas ${rs.filter((r) => r.status >= 400).length}, con drop ${rs.filter((r) => r.drop).length}, con razonamiento que vuelve ${rs.filter((r) => r.think > 0).length}, cambios de tools/system entre vueltas ${changed}, caché escrita por vuelta ${avg((u) => u.write)}, leída por vuelta ${avg((u) => u.read)}, US$ ${ok.reduce((n, r) => n + cost(r.usage!), 0).toFixed(3)}`);
  }
  const all = results.length;
  say(`\nTotal: ${results.filter((x) => x.failed).length}/${all} corridas fallidas; ${reqs.length} peticiones (${reqs.length - chat.length} revisiones); US$ ${spent().toFixed(3)}`);
});
