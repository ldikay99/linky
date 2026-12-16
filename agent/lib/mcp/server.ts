/**
 * Servidor MCP de Linky (stdio, JSON-RPC 2.0 por líneas), sin dependencias nuevas.
 * Cada herramienta ejecuta el CLI de Linky en un proceso hijo, ya caliente si lo hay (warm.ts), con tiempo máximo; al
 * vencer se mata el árbol completo. Al cerrarse el cliente se terminan todos los hijos: nunca quedan procesos zombis.
 * Las herramientas que usan el navegador compartido se ejecutan de a una (sin choques por el perfil).
 */
import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { errorOutput } from "../cli/output.js";
import { errorLine } from "../security/redact.js";
import { parseJsonText } from "../storage/jsonFile.js";
import { cliEntry, COMPILE_CACHE } from "./cliEntry.js";
import { jsonSchema, TOOLS, type ToolDef } from "./tools.js";
import { createWarm, type CliOutput } from "./warm.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const DEFAULT_TIMEOUT = 120_000;
const PROTOCOL = "2025-06-18";

const children = new Set<ChildProcess>();

function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || !child.pid) return;
  try {
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else process.kill(-child.pid, "SIGKILL"); // grupo de procesos (detached)
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      /* ya terminó */
    }
  }
}

/** Igual, sin detener al proceso que llama mientras Windows recorre el árbol (tiempo vencido o cancelación). */
function killTreeSoon(child: ChildProcess): void {
  if (process.platform !== "win32" || child.exitCode !== null || !child.pid) return killTree(child);
  execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, (e) => e && child.kill("SIGKILL"));
}

/** Procesos calientes de este servidor (ver warm.ts). */
const warm = createWarm({ kill: killTreeSoon });
/** El entorno de este proceso: lo común a todas las llamadas. */
const sharedEnv = () => ({ ...process.env, NODE_COMPILE_CACHE: COMPILE_CACHE, NO_COLOR: "1" });
export const warmLimits = warm.limits;
export const warmStats = warm.stats;
export const warmPids = warm.pids;
/** Cierra los procesos en espera de una persona. */
export const forgetWarm = warm.forget;
/** Deja un proceso listo antes de la primera pregunta. */
export async function warmUp(): Promise<void> {
  const entry = await cliEntry();
  if (entry.length === 1) warm.ready(entry[0], sharedEnv());
}

/** Termina todos los procesos del CLI, calientes o no (al apagarse la web o el MCP). */
export function killAllChildren(): void {
  for (const c of children) killTree(c);
  warm.close(killTree);
}

function shutdown(code = 0): never {
  killAllChildren();
  process.exit(code);
}

/**
 * Ejecuta el CLI y devuelve stdout/stderr. Mata el árbol si excede el tiempo o si se aborta.
 * `env` agrega variables al proceso hijo (p. ej. el directorio de datos de cada persona en la web). `owner`: de quién es
 * la llamada; con ella se usa un proceso caliente, que nunca atiende a otra persona. Sin ella, un proceso nuevo.
 */
export async function runCli(
  args: string[],
  timeoutMs = DEFAULT_TIMEOUT,
  opts: { env?: Record<string, string>; signal?: AbortSignal; owner?: string } = {},
): Promise<CliOutput> {
  const entry = await cliEntry();
  if (opts.signal?.aborted) return { code: null, stdout: "", stderr: "", timedOut: false };
  // Quién accede a los secretos (auditoría): mcp, salvo que el proceso que llama diga otra cosa (la web).
  const env = { ...process.env, LINKY_SECRET_ACTOR: process.env.LINKY_SECRET_ACTOR || "mcp", ...opts.env, NODE_COMPILE_CACHE: COMPILE_CACHE, NO_COLOR: "1" };
  if (opts.owner && entry.length === 1) {
    const r = await warm.run(entry[0], args, env, { owner: opts.owner, timeoutMs, signal: opts.signal, shared: sharedEnv() });
    if (r) return r;
  }
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [...entry, ...args], {
      cwd: ROOT,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    children.add(child);
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout!.on("data", (d) => (stdout += d));
    child.stderr!.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => {
      timedOut = true;
      killTreeSoon(child);
    }, timeoutMs);
    const onAbort = () => killTreeSoon(child);
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    child.on("close", (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      children.delete(child);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

// Cola para herramientas de navegador (un solo uso del perfil a la vez).
let browserQueue: Promise<unknown> = Promise.resolve();
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = browserQueue.then(fn, fn);
  browserQueue = next.catch(() => undefined);
  return next;
}

async function callTool(tool: ToolDef, params: Record<string, unknown>) {
  let args: string[];
  try {
    args = tool.toArgs(params ?? {});
  } catch (e) {
    // Mismo JSON que un error del CLI: qué pasó y, si lo hay, el comando que sigue.
    return { content: [{ type: "text", text: JSON.stringify(errorOutput(e)) }], isError: true };
  }
  const exec = () => runCli(args, tool.timeoutMs, { owner: "mcp" });
  const r = await (tool.browser ? serialized(exec) : exec());
  if (r.timedOut) {
    return { content: [{ type: "text", text: `Tiempo agotado (${Math.round((tool.timeoutMs ?? DEFAULT_TIMEOUT) / 1000)} s); el proceso se cerró por completo. Reintenta o revisa con linky_doctor.` }], isError: true };
  }
  const text = (r.stdout.trim() || r.stderr.trim() || "(sin salida)").slice(0, 200_000);
  return { content: [{ type: "text", text }], isError: r.code !== 0 };
}

type Rpc = { jsonrpc: "2.0"; id?: number | string | null; method: string; params?: Record<string, unknown> };

function send(msg: unknown) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

async function handle(req: Rpc) {
  const reply = (result: unknown) => req.id !== undefined && send({ jsonrpc: "2.0", id: req.id, result });
  const fail = (code: number, message: string) => req.id !== undefined && send({ jsonrpc: "2.0", id: req.id, error: { code, message } });
  switch (req.method) {
    case "initialize":
      return reply({
        protocolVersion: typeof req.params?.protocolVersion === "string" ? req.params.protocolVersion : PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "linky", version: "0.3.0" },
        instructions:
          "Linky registra el día de la persona en Azure DevOps, Ripor y Google Chat. Empieza con linky_doctor o linky_day. " +
          "Toda escritura va con preview → mostrar a la persona → approved=true solo con su 'sí'. Nunca inventar horas, tareas, reuniones ni evidencias. " +
          "Descripciones sin fechas. Reglas completas en AGENTS.md y skills/.",
      });
    case "notifications/initialized":
    case "notifications/cancelled":
      return;
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: jsonSchema(t) })) });
    case "tools/call": {
      const name = String(req.params?.name ?? "");
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) return fail(-32602, `Herramienta desconocida: ${name}`);
      const args = req.params?.arguments ?? {};
      if (typeof args !== "object" || Array.isArray(args)) return fail(-32602, `arguments de ${name} debe ser un objeto.`);
      return reply(await callTool(tool, args as Record<string, unknown>));
    }
    default:
      return fail(-32601, `Método no soportado: ${req.method}`);
  }
}

export function startServer(): void {
  process.on("SIGINT", () => shutdown(0));
  process.on("SIGTERM", () => shutdown(0));
  process.on("SIGHUP", () => shutdown(0));
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let req: Rpc;
    try {
      req = parseJsonText<Rpc>(line, "mensaje"); // sin el BOM que PowerShell antepone a la primera línea
    } catch {
      return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON inválido" } });
    }
    void handle(req).catch((e) => req.id !== undefined && send({ jsonrpc: "2.0", id: req.id, error: { code: -32603, message: errorLine(e) } }));
  });
  // El cliente cerró la conexión: terminar hijos y salir (sin zombis).
  rl.on("close", () => shutdown(0));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) startServer();
