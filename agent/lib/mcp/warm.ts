/**
 * Procesos del CLI ya calientes: Node arrancado y el CLI cargado, a la espera. Una llamada los usa en milisegundos en vez de
 * lanzar un proceso y cargar todo cada vez.
 *
 * Aislamiento: un proceso atiende una llamada a la vez y, desde la primera, solo a esa persona; nunca pasa a otra. Entre
 * llamadas de la misma persona no queda estado (ver warmHost.ts). Si uno falla, se cuelga o deja algo abierto, se cierra y
 * el siguiente toma su lugar. Sin compilado, o si el proceso no alcanzó a empezar, runCli lanza el CLI como siempre.
 */
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const HOST = path.join(ROOT, "agent", "lib", "mcp", "warmHost.ts");
/** Un proceso sin uso se cierra; uno muy usado se cambia por otro. */
const IDLE_MS = 120_000, MAX_USES = 100;
/** Espera antes de reponer el de repuesto: no compite con la llamada que se lo llevó. */
const REFILL_MS = 150;
/** Cuánto se espera a que termine solo un proceso que dejó algo abierto. */
const DRAIN_MS = 15_000;

export type CliOutput = { code: number | null; stdout: string; stderr: string; timedOut: boolean };
type Reply = { type: "ready" } | { type: "started"; id: number } | { type: "refused"; id: number } | { type: "done"; id: number; code: number; stdout: string; stderr: string; reusable: boolean };
type Host = { /** Único aunque el sistema repita el pid. */ serial: number; child: ChildProcess; kind: string; owner: string | null; busy: boolean; uses: number; since: number; out: string; err: string; on?: (m: Reply) => void; idle?: NodeJS.Timeout };
export type WarmStats = { busy: number; idle: number; spare: number; started: number; reused: number };

/** Variables que Node lee solo al arrancar: un proceso sirve para una llamada si arrancó con las mismas. */
const AT_START = /^(NODE_(?!COMPILE_CACHE$)|TZ$|SSL_CERT_|(HTTPS?|NO|ALL)_PROXY$)/i;
const atStart = (env: NodeJS.ProcessEnv) => Object.entries(env).filter(([k, v]) => AT_START.test(k) && v !== undefined);
const kindOf = (entry: string, env: NodeJS.ProcessEnv) => JSON.stringify([entry, ...atStart(env).sort(([a], [b]) => (a < b ? -1 : 1))]);
/** Con qué arranca: lo del servidor y esas variables. Lo de la persona (claves, rol) llega solo con cada llamada. */
const bootEnv = (env: NodeJS.ProcessEnv, shared: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...Object.fromEntries(Object.entries(shared).filter(([k]) => !AT_START.test(k))), ...Object.fromEntries(atStart(env)) });

export function createWarm(opts: { kill: (c: ChildProcess) => void; max?: number; spares?: number; idleMs?: number }) {
  const hosts = new Set<Host>();
  const idleMs = opts.idleMs ?? IDLE_MS;
  let max = opts.max ?? 4;
  let spares = opts.spares ?? 1;
  let closed = false;
  let refill: NodeJS.Timeout | undefined;
  let ids = 0;
  const count = { started: 0, reused: 0 };

  /** Un proceso en espera no mantiene vivo a quien lo lanzó. */
  function hold(h: Host, on: boolean) {
    const way = on ? "ref" : "unref";
    h.child[way]();
    h.child.channel?.[way]();
    for (const s of [h.child.stdout, h.child.stderr]) (s as unknown as { ref?(): void; unref?(): void } | null)?.[way]?.();
  }

  function start(entry: string, env: NodeJS.ProcessEnv, owner: string | null): Host {
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", HOST, entry], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe", "ipc"], windowsHide: true, detached: process.platform !== "win32" });
    const h: Host = { serial: count.started, child, kind: kindOf(entry, env), owner, busy: false, uses: 0, since: Date.now(), out: "", err: "" };
    hosts.add(h);
    count.started++;
    child.stdout!.on("data", (d) => (h.out += d));
    child.stderr!.on("data", (d) => (h.err += d));
    child.on("message", (m) => h.on?.(m as Reply));
    child.on("error", () => hosts.delete(h));
    child.on("exit", () => (hosts.delete(h), clearTimeout(h.idle)));
    hold(h, false);
    return h;
  }

  /** Cierra uno que no está trabajando: al quedarse sin canal termina solo. */
  function retire(h: Host) {
    hosts.delete(h);
    clearTimeout(h.idle);
    if (h.child.connected) h.child.disconnect();
    else h.child.kill();
  }

  /** Deja lugar para uno más: sale el que lleva más tiempo sin uso. */
  function makeRoom(room = 1) {
    const free = [...hosts].filter((h) => !h.busy).sort((a, b) => a.since - b.since);
    while (hosts.size + room > max && free.length) retire(free.shift()!);
  }

  function keepSpares(entry: string, env: NodeJS.ProcessEnv) {
    if (closed || refill) return;
    refill = setTimeout(() => {
      refill = undefined;
      const kind = kindOf(entry, env);
      for (const h of hosts) if (!h.busy && h.kind !== kind && h.owner === null) retire(h); // el código cambió
      let n = [...hosts].filter((h) => h.owner === null && !h.busy).length;
      for (; n < spares && hosts.size < max && !closed; n++) start(entry, env, null);
    }, REFILL_MS);
    refill.unref();
  }

  function take(entry: string, env: NodeJS.ProcessEnv, owner: string, shared: NodeJS.ProcessEnv): Host {
    const kind = kindOf(entry, env);
    const free = [...hosts].filter((h) => !h.busy && h.child.connected);
    // Primero uno suyo; luego uno que aún no es de nadie. Nunca el de otra persona.
    let h = free.find((x) => x.owner === owner && x.kind === kind) ?? free.find((x) => x.owner === null && x.kind === kind);
    if (h) count.reused++;
    else {
      makeRoom();
      h = start(entry, bootEnv(env, shared), owner);
    }
    h.owner = owner;
    h.busy = true;
    clearTimeout(h.idle);
    hold(h, true);
    return h;
  }

  /** Corre el CLI en un proceso caliente. null: no llegó a empezar (se puede lanzar como siempre sin riesgo de repetir). */
  async function run(...a: Parameters<typeof once>): Promise<CliOutput | null> {
    // Uno que murió mientras esperaba se nota al usarlo: se prueba con otro.
    return (await once(...a)) ?? (a[3].signal?.aborted ? null : once(...a));
  }

  function once(entry: string, args: string[], env: NodeJS.ProcessEnv, o: { owner: string; timeoutMs: number; signal?: AbortSignal; shared: NodeJS.ProcessEnv }): Promise<CliOutput | null> {
    if (closed) return Promise.resolve(null);
    const h = take(entry, env, o.owner, o.shared);
    const id = ++ids;
    keepSpares(entry, o.shared);
    return new Promise((resolve) => {
      let started = false;
      let timedOut = false;
      let done: Extract<Reply, { type: "done" }> | undefined;
      let drain: NodeJS.Timeout | undefined;
      const stop = () => opts.kill(h.child);
      const timer = setTimeout(() => ((timedOut = true), stop()), o.timeoutMs);
      o.signal?.addEventListener("abort", stop, { once: true });
      const settle = (r: CliOutput | null) => {
        clearTimeout(timer);
        clearTimeout(drain);
        o.signal?.removeEventListener("abort", stop);
        h.child.off("close", onClose);
        h.on = undefined;
        resolve(r);
      };
      const onClose = (code: number | null) => {
        hosts.delete(h);
        if (!started && !timedOut && !o.signal?.aborted) return settle(null);
        settle(done ? { code: done.code, stdout: done.stdout + h.out, stderr: done.stderr + h.err, timedOut: false } : { code: timedOut ? null : code, stdout: h.out, stderr: h.err, timedOut });
      };
      h.child.on("close", onClose);
      h.on = (m) => {
        if (m.type === "ready" || m.id !== id) return;
        if (m.type === "started") started = true;
        else if (m.type === "refused") {
          retire(h);
          settle(null);
        } else if (!m.reusable) {
          done = m; // termina solo: se espera para no soltar el turno antes de tiempo
          drain = setTimeout(stop, DRAIN_MS);
        } else {
          h.busy = false;
          h.uses++;
          h.since = Date.now();
          settle({ code: m.code, stdout: m.stdout, stderr: m.stderr, timedOut: false });
          if (closed || h.uses >= MAX_USES || hosts.size > max) retire(h);
          else {
            hold(h, false);
            h.idle = setTimeout(() => retire(h), idleMs);
            h.idle.unref();
          }
        }
      };
      h.child.send({ type: "run", id, owner: o.owner, args, env, timeoutMs: o.timeoutMs }, (e) => e && h.child.kill());
    });
  }

  return {
    run,
    /** Deja listo el primero antes de que alguien pregunte. */
    ready: (entry: string, env: NodeJS.ProcessEnv) => keepSpares(entry, env),
    /** Cuántos procesos como máximo (con los que esperan) y cuántos de repuesto. */
    limits(next: { max?: number; spares?: number }) {
      max = next.max ?? max;
      spares = next.spares ?? spares;
      makeRoom(0);
    },
    /** Cierra los procesos en espera de una persona (al borrar sus datos o salir). */
    forget(owner: string) {
      for (const h of hosts) if (h.owner === owner && !h.busy) retire(h);
    },
    /** `kill`: cómo cerrar los que trabajan, antes de que este proceso termine. */
    close(kill: (c: ChildProcess) => void) {
      closed = true;
      clearTimeout(refill);
      for (const h of [...hosts]) {
        if (h.busy) kill(h.child);
        else {
          retire(h);
          h.child.kill("SIGKILL");
        }
      }
      hosts.clear();
    },
    stats(): WarmStats {
      const all = [...hosts];
      return { busy: all.filter((h) => h.busy).length, idle: all.filter((h) => !h.busy && h.owner !== null).length, spare: all.filter((h) => !h.busy && h.owner === null).length, ...count };
    },
    /** Procesos vivos (pruebas). */
    pids: () => [...hosts].map((h) => ({ serial: h.serial, pid: h.child.pid!, owner: h.owner, busy: h.busy })),
  };
}

export type Warm = ReturnType<typeof createWarm>;
