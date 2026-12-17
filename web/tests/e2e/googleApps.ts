/** Maneja el Google Apps Script simulado (google-apps.worker.mjs): sus peticiones llegan al servidor de la prueba. */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MessageChannel, Worker } from "node:worker_threads";
import type { FastifyInstance } from "fastify";
import { HOST } from "../harness.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUENTE = path.resolve(HERE, "../../../google/puente/Puente.gs");
export const LINKY = "https://linky.prueba.co";

export type SheetSeed = { gid: number; name: string; data?: unknown[][]; merges?: string[]; reject?: Record<string, unknown[]>; locked?: string[]; formats?: unknown; conditional?: unknown; maxRows?: number; maxCols?: number };
export type SheetState = { cells: Record<string, unknown>; formats: unknown; conditional: unknown; merges: string[]; sheets: number };
export type GoogleApps = Awaited<ReturnType<typeof startGoogleApps>>;

export async function startGoogleApps(app: () => FastifyInstance) {
  const { port1, port2 } = new MessageChannel();
  const signal = new SharedArrayBuffer(4);
  const flag = new Int32Array(signal);
  const worker = new Worker(path.join(HERE, "google-apps.worker.mjs"), { workerData: { file: PUENTE, port: port2, signal, linky: LINKY }, transferList: [port2] });
  port1.on("message", (r: { url: string; method: string; headers?: Record<string, string>; contentType: string; payload: string }) => {
    void app()
      .inject({ method: "POST", url: r.url.slice(LINKY.length), headers: { host: HOST, "content-type": r.contentType, ...r.headers }, payload: r.payload, remoteAddress: "34.116.22.10" })
      .then((x) => ({ status: x.statusCode, body: x.body }), () => ({ status: 500, body: "{}" }))
      .then((answer) => {
        port1.postMessage(answer);
        Atomics.store(flag, 0, 1);
        Atomics.notify(flag, 0);
      });
  });
  let n = 0;
  const calls = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  worker.on("message", (m: { n: number; value?: unknown; error?: string }) => {
    const c = calls.get(m.n);
    calls.delete(m.n);
    if (m.error) c?.reject(new Error(m.error));
    else c?.resolve(m.value);
  });
  const call = <T>(op: string, input?: unknown) =>
    new Promise<T>((resolve, reject) => {
      calls.set(++n, { resolve: resolve as (v: unknown) => void, reject });
      worker.postMessage({ n, op, input });
    });
  return {
    file: (f: { id: string; title: string; sheets?: SheetSeed[]; people?: string[]; excel?: boolean }) => call<void>("file", f),
    person: (p: { email: string; events?: unknown[]; mail?: unknown[]; scopes?: Record<string, boolean>; noAdvanced?: boolean; busy?: boolean }) => call<void>("person", p),
    open: (email: string, url: string) => call<string>("open", { email, url }),
    tick: (email: string, skip = 0) => call<number>("tick", { email, skip }),
    state: (email: string) => call<{ props: Record<string, string>; triggers: number; slept: number; mailCalls: number }>("state", { email }),
    world: (patch: { net?: "ok" | "caida" | "pierde"; deleteTriggerFails?: number; scriptLocked?: boolean }) => call<void>("world", patch),
    log: () => call<Array<{ url: string; payload: string; auth?: string }>>("log"),
    put: (id: string, gid: number, cell: string, value: unknown) => call<void>("put", { id, gid, cell, value }),
    insertRow: (id: string, gid: number, before: number) => call<void>("insertRow", { id, gid, before }),
    read: (id: string, gid: number) => call<SheetState>("read", { id, gid }),
    close: async () => {
      port1.close();
      await worker.terminate();
    },
  };
}

/** Mientras `work` espera, pasan los minutos: corre el activador de la persona una y otra vez. */
export async function withMinutes<T>(g: GoogleApps, email: string, work: Promise<T>): Promise<T> {
  let on = true;
  const loop = (async () => {
    while (on) {
      await g.tick(email);
      await new Promise((r) => setTimeout(r, 40));
    }
  })();
  try {
    return await work;
  } finally {
    on = false;
    await loop;
  }
}
