/** Maneja el Google Apps Script simulado (google-apps.worker.mjs): sus peticiones llegan al servidor de la prueba. */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MessageChannel, Worker } from "node:worker_threads";
import type { FastifyInstance } from "fastify";
import { HOST } from "../harness.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUENTE = path.resolve(HERE, "../../../google/puente/Puente.gs");
export const LINKY = "https://linky.prueba.co";

export type SheetSeed = { gid: number; name: string; data?: unknown[][]; merges?: string[]; reject?: Record<string, unknown[]>; locked?: string[]; /** Cómo se ve cada celda: «fila:columna» → «B7B7B7*». */ looks?: Record<string, string>; formats?: unknown; conditional?: unknown; maxRows?: number; maxCols?: number };
export type SheetState = { cells: Record<string, unknown>; formats: unknown; conditional: unknown; merges: string[]; sheets: number; looks: Record<string, string> };
export type GoogleApps = Awaited<ReturnType<typeof startGoogleApps>>;

/** `direct: false`: una dirección a la que Google no llega, con el manifiesto que le corresponde (sin salir a internet ni activadores). */
export async function startGoogleApps(app: () => FastifyInstance, { linky = LINKY, direct = true }: { linky?: string; direct?: boolean } = {}) {
  const { port1, port2 } = new MessageChannel();
  const signal = new SharedArrayBuffer(4);
  const flag = new Int32Array(signal);
  const worker = new Worker(path.join(HERE, "google-apps.worker.mjs"), { workerData: { file: PUENTE, port: port2, signal, linky }, transferList: [port2] });
  port1.on("message", (r: { url: string; method: string; headers?: Record<string, string>; contentType: string; payload: string }) => {
    void app()
      .inject({ method: "POST", url: r.url.slice(linky.length), headers: { host: HOST, "content-type": r.contentType, ...r.headers }, payload: r.payload, remoteAddress: "34.116.22.10" })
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
  await call<void>("world", { direct });
  return {
    page: (email: string, url: string) => call<{ html: string; frame: string }>("page", { email, url }),
    run: (email: string, fn: string, ...args: unknown[]) => call<string>("run", { email, fn, args }),
    file: (f: { id: string; title: string; sheets?: SheetSeed[]; people?: string[]; excel?: boolean; /** Un Excel en Drive, en base64. */ xlsx?: string; readers?: string[]; mime?: string }) => call<void>("file", f),
    drive: (id: string) => call<{ xlsx: string; md5: string; revisions: Array<{ id: string; md5: string; by: string }>; uploads: number }>("drive", { id }),
    driveSave: (id: string, xlsx: string, by: string) => call<void>("driveSave", { id, xlsx, by }),
    driveNext: (o: { mangle?: string; saveAfter?: { xlsx: string; by: string } }) => call<void>("driveNext", o),
    person: (p: { email: string; events?: unknown[]; mail?: unknown[]; scopes?: Record<string, boolean>; noAdvanced?: boolean; busy?: boolean; labels?: Array<{ id: string; name: string }>; aliases?: string[] }) => call<void>("person", p),
    /** Un archivo o una carpeta de Drive (un Doc lleva su texto en `doc`). */
    item: (f: { id: string; title: string; folder?: boolean; doc?: string; parents?: string[]; people?: string[]; readers?: string[]; mime?: string; owner?: string; /** Contenido en base64. */ bytes?: string; /** Un Doc de Google: su PDF, en base64. */ office?: string }) => call<void>("item", f),
    content: (o: { id: string }) => call<{ bytes?: string; previous: string[] }>("content", o),
    lists: () => call<number>("lists"),
    /** Quién solo puede ver un archivo. */
    readers: (x: { id: string; readers: string[] }) => call<void>("readers", x),
    look: (o: { id: string }) => call<{ title: string; parents: string[]; version: number; doc?: string; perms: Array<{ correo: string; rol: string; aviso: boolean }>; app: Record<string, string>; size: number; mime?: string }>("look", o),
    children: (o: { id: string }) => call<Array<{ id: string; title: string; mime?: string; size: number; bytes?: string }>>("children", o),
    /** Alguien cambia el archivo desde Google: su versión sube. */
    touch: (o: { id: string; by?: string }) => call<void>("touch", o),
    /** Los correos que envió el puente, con su MIME. */
    sent: () => call<Array<{ from: string; as: string; to: string; cc: string; subject: string; raw: string }>>("sent"),
    open: (email: string, url: string) => call<string>("open", { email, url }),
    tick: (email: string, skip = 0) => call<number>("tick", { email, skip }),
    state: (email: string) => call<{ props: Record<string, string>; triggers: number; slept: number; mailCalls: number }>("state", { email }),
    world: (patch: { net?: "ok" | "caida" | "pierde"; deleteTriggerFails?: number; scriptLocked?: boolean; insertFails?: boolean }) => call<void>("world", patch),
    log: () => call<Array<{ url: string; payload: string; auth?: string }>>("log"),
    put: (id: string, gid: number, cell: string, value: unknown) => call<void>("put", { id, gid, cell, value }),
    insertRow: (id: string, gid: number, before: number) => call<void>("insertRow", { id, gid, before }),
    read: (id: string, gid: number) => call<SheetState>("read", { id, gid }),
    sheets: (id: string) => call<Array<{ gid: number; name: string }>>("sheets", { id }),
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

export type BrowserPage = { correo: string; version: number };
type Person = { req(method: "POST", url: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> };

/** Lo que hace la interfaz al conectar por el navegador: abre la página y le entrega a Linky el código que ella trae. */
export async function joinByBrowser(g: GoogleApps, p: Person, email: string) {
  const { html, frame } = await g.page(email, String((await p.req("POST", "/api/connectors/google/puente/start")).body.url));
  const data = JSON.parse(/\)\((\{"linky".*?\})\);<\/script>/.exec(html)![1]) as { linky: string; codigo: string; correo: string; version: number };
  return { frame, data, joined: await p.req("POST", "/api/connectors/google/puente/join", { codigo: data.codigo, correo: data.correo, version: data.version }) };
}

/** Linky abierta con la página de Google al lado, mientras `work` espera. Devuelve también las tareas que pasaron. */
export async function withPage<T>(g: GoogleApps, p: Person, email: string, work: Promise<T>): Promise<T> {
  let on = true;
  const loop = (async () => {
    let entregas: unknown[] = [];
    while (on) {
      const r = await p.req("POST", "/api/connectors/google/puente/lap", { correo: email, version: 2, entregas });
      const tareas = (r.body.tareas ?? []) as unknown[];
      entregas = tareas.length ? (JSON.parse(await g.run(email, "atender", JSON.stringify(tareas))) as { entregas: unknown[] }).entregas : [];
      if (!tareas.length) await new Promise((x) => setTimeout(x, 40));
    }
  })();
  try {
    return await work;
  } finally {
    on = false;
    await loop;
  }
}
