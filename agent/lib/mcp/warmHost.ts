/**
 * Proceso caliente del CLI (lo lanza warm.ts con node, sin compilar): carga el CLI ya compilado y espera. Cada llamada es una
 * copia nueva del programa: todo el estado que guardan sus módulos nace y muere con ella, y el entorno, los argumentos y el
 * código de salida se ponen desde cero. Solo atiende a la persona de su primera llamada; a otra le responde que no.
 *
 * Si una llamada deja algo abierto (un navegador, un proceso hijo, un temporizador), el proceso no se reutiliza: termina solo,
 * como el CLI de siempre, y quien lo lanzó espera ese final. Si el servidor se cae, se cierra.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";

type Run = { type: "run"; id: number; owner: string; args: string[]; env: Record<string, string>; timeoutMs: number };
type Cli = (exports: unknown, require: NodeJS.Require, module: { exports: { done?: Promise<void> } }, filename: string, dirname: string) => void;

const file = process.argv[2];
const require = createRequire(file);
const source = readFileSync(file, "utf8").replace(/^#!.*/, "");
const cli = new vm.Script(`(function (exports, require, module, __filename, __dirname) {${source}\n})`, {
  filename: file,
  importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
}).runInThisContext() as Cli;
new Headers(); // carga de una vez el cliente HTTP de Node

const real = { out: process.stdout.write.bind(process.stdout), err: process.stderr.write.bind(process.stderr) };
const base = { ...process.env };
/** Si el servidor ya no está, no hay a quién decirle. */
const tell = (m: unknown, then: () => void = () => undefined) => (process.connected ? process.send!(m, undefined, undefined, then) : then());
let owner: string | null = null;
let running = false;
/** Hasta cuándo puede seguir una llamada si el servidor ya no está. */
let deadline = 0;

function setEnv(env: NodeJS.ProcessEnv) {
  for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
  Object.assign(process.env, env);
}

/** Lo que mantiene vivo al proceso y los avisos que escucha: si crecen, la llamada dejó algo abierto. */
function open(): Map<string, number> {
  const n = new Map<string, number>();
  for (const r of process.getActiveResourcesInfo()) n.set(r, (n.get(r) ?? 0) + 1);
  for (const e of process.eventNames()) n.set(`on:${String(e)}`, process.listenerCount(e));
  return n;
}
async function leftOpen(before: Map<string, number>): Promise<boolean> {
  for (let i = 0; ; i++) {
    if ([...open()].every(([k, v]) => v <= (before.get(k) ?? 0))) return false;
    if (i === 5) return true;
    await new Promise((r) => setImmediate(r));
  }
}

async function run(m: Run) {
  running = true;
  deadline = Date.now() + m.timeoutMs;
  let stdout = "";
  let stderr = "";
  const keep = (add: (s: string) => void) =>
    ((chunk: string | Uint8Array, enc?: unknown, cb?: unknown) => {
      add(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      const done = typeof enc === "function" ? enc : cb;
      if (typeof done === "function") process.nextTick(done as () => void);
      return true;
    }) as typeof process.stdout.write;
  const before = open();
  setEnv(m.env);
  process.argv = [process.execPath, file, ...m.args];
  process.exitCode = undefined;
  process.stdout.write = keep((s) => (stdout += s));
  process.stderr.write = keep((s) => (stderr += s));
  tell({ type: "started", id: m.id });
  try {
    const module: { exports: { done?: Promise<void> } } = { exports: {} };
    cli.call(module.exports, module.exports, require, module, file, path.dirname(file));
    await module.exports.done;
  } catch (e) {
    stderr += `${(e as Error)?.stack ?? String(e)}\n`;
    process.exitCode = 1;
  }
  const dirty = await leftOpen(before);
  process.stdout.write = real.out;
  process.stderr.write = real.err;
  const code = Number(process.exitCode ?? 0);
  if (dirty) {
    // Lo que quede abierto termina a su ritmo y el proceso se cierra solo con su código.
    tell({ type: "done", id: m.id, code, stdout, stderr, reusable: false }, () => {
      process.removeListener("disconnect", onDisconnect);
      process.disconnect?.();
    });
    return;
  }
  process.exitCode = undefined;
  process.argv = [process.execPath, file];
  setEnv(base); // nada de la llamada (claves incluidas) espera a la siguiente
  running = false;
  tell({ type: "done", id: m.id, code, stdout, stderr, reusable: true });
}

function onDisconnect() {
  if (!running) process.exit(0);
  // Una escritura a medias se deja terminar, pero nunca más allá de su tiempo.
  setTimeout(() => process.exit(1), Math.max(0, deadline - Date.now())).unref();
  const wait = setInterval(() => !running && process.exit(0), 50);
  wait.unref();
}

process.on("disconnect", onDisconnect);
process.on("message", (m: Run) => {
  if (m?.type !== "run") return;
  if (running || (owner !== null && owner !== m.owner)) return tell({ type: "refused", id: m.id });
  owner = m.owner;
  void run(m);
});
tell({ type: "ready" });
