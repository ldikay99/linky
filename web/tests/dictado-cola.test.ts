/**
 * La fila del dictado con el servidor fallando: caídas cortas y largas, 500 a 504, sin respuesta, 429, sesión vencida, audio
 * rechazado, trozos en desorden, repetidos y descartados. Reloj falso y transcriptor doble: el «audio» es el texto que se dijo.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, transcribe } from "../client/src/api.js";
import { ATTEMPT_MS, DictationQueue, MAX_HELD_BYTES, MAX_STRIKES, PARALLEL } from "../client/src/features/chat/dictationQueue.js";
import { STT_CODE, type DictationFailure } from "../shared/dictation.js";

const OUT: Record<string, string> = { a: "Revisé la HU de pagos", b: "y creé la Task", c: "con sus pruebas", d: "en el sprint", e: "de hoy" };
const FULL = "Revisé la HU de pagos y creé la Task con sus pruebas en el sprint de hoy";
type Answer = (word: string, signal: AbortSignal) => Promise<string>;

function setup(answer: Answer) {
  const net = { answer, calls: [] as string[], context: [] as string[], flying: 0, peak: 0 };
  let held = 0;
  const failures: DictationFailure[] = [];
  const q = new DictationQueue({
    send: async (audio, context, signal) => {
      const word = await audio.text();
      net.calls.push(word);
      net.context.push(context);
      net.peak = Math.max(net.peak, ++net.flying);
      try {
        return await net.answer(word, signal);
      } finally {
        net.flying--;
      }
    },
    onHold: (d) => (held += d),
  });
  q.listen({ onChange: () => undefined, onFailure: (k) => failures.push(k) });
  return { q, net, failures, say: (...words: string[]) => words.forEach((w) => q.reserve()(new Blob([w]))), held: () => held };
}
const ok: Answer = async (w) => OUT[w] ?? w;
const fail = (status: number, code?: string, retryAfter?: number): Answer => async () => {
  throw new ApiError("no", status, code, retryAfter);
};
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.spyOn(Math, "random").mockReturnValue(0);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("el servidor se cae y vuelve", () => {
  it.each([0, 500, 502, 503, 504, 408])("con %i: los trozos esperan en orden y el texto queda completo, sin repetir", async (status) => {
    const { q, net, say, held } = setup(ok);
    say("a");
    await pass(0);
    net.answer = fail(status);
    say("b", "c");
    await pass(3_000);
    say("d", "e"); // se sigue grabando
    await pass(3_000);
    expect(q.text()).toBe(OUT.a);
    expect(q.waiting).toBe(4);
    expect(q.problem).toBe("server");
    expect(held()).toBe(4);
    net.answer = ok;
    await pass(16_000);
    expect(q.text()).toBe(FULL);
    expect([q.pending, q.failed, q.problem, held()]).toEqual([false, 0, null, 0]);
  });

  it("si tarda mucho, prueba con un solo trozo cada vez más espaciado y al volver no manda todo de golpe", async () => {
    const { q, net, say } = setup(fail(0));
    say(...Array.from({ length: 40 }, (_, i) => `t${i}`));
    await pass(20 * 60_000);
    expect(q.waiting).toBe(40); // nada se da por perdido
    expect(net.calls.length).toBeLessThan(60);
    net.peak = 0;
    net.answer = async (w) => (await new Promise((r) => setTimeout(r, 200)), w);
    await pass(90_000);
    expect(net.peak).toBeLessThanOrEqual(PARALLEL);
    expect(q.text()).toBe(Array.from({ length: 40 }, (_, i) => `t${i}`).join(" "));
  });

  it("si vuelve la red, prueba de inmediato", async () => {
    const { q, net, say } = setup(fail(0));
    say("a");
    await pass(60_000);
    net.answer = ok;
    q.kick();
    await pass(0);
    expect(q.text()).toBe(OUT.a);
  });

  it("sin respuesta se corta el intento a tiempo; si esa respuesta llega tarde, el texto no se duplica", async () => {
    const { q, net, say } = setup((w) => new Promise((r) => setTimeout(() => r(OUT[w]), ATTEMPT_MS + 1_500)));
    say("a", "b");
    await pass(ATTEMPT_MS - 1);
    expect(q.problem).toBeNull();
    await pass(1);
    expect(q.problem).toBe("server");
    net.answer = ok;
    await pass(30_000);
    expect(q.text()).toBe(`${OUT.a} ${OUT.b}`);
  });

  it("repetir un trozo que el servidor sí había procesado no duplica el texto", async () => {
    const done: string[] = [];
    const { q, net, say } = setup(async (w) => {
      done.push(w); // el servidor lo transcribió, pero la respuesta se perdió
      throw new ApiError("sin red", 0);
    });
    say("a");
    await pass(0);
    net.answer = async (w) => (done.push(w), OUT[w]);
    say("b");
    await pass(5_000);
    expect(done.filter((w) => w === "a")).toHaveLength(2);
    expect(q.text()).toBe(`${OUT.a} ${OUT.b}`);
  });
});

describe("orden", () => {
  it("las respuestas en desorden se escriben en orden, con lo anterior como contexto", async () => {
    const late: Record<string, number> = { a: 900, b: 100, c: 500 };
    const { q, net, say } = setup((w) => new Promise((r) => setTimeout(() => r(OUT[w]), late[w] ?? 0)));
    say("a", "b", "c");
    await pass(600);
    expect(q.text()).toBe("");
    await pass(300);
    expect(q.text()).toBe("Revisé la HU de pagos y creé la Task con sus pruebas");
    say("d");
    await pass(0);
    expect(net.context.at(-1)).toContain("con sus pruebas");
  });

  it("un trozo que se cierra después conserva su lugar", async () => {
    const { q } = setup(ok);
    const first = q.reserve();
    q.reserve()(new Blob(["b"]));
    await pass(0);
    expect(q.text()).toBe("");
    first(new Blob(["a"]));
    await pass(0);
    expect(q.text()).toBe(`${OUT.a} ${OUT.b}`);
  });

  it("lo que sigue con el dictado del navegador se ve ya, y lo pendiente entra en su lugar", async () => {
    const { q, net, say } = setup(fail(502, STT_CODE.provider));
    say("a");
    await pass(0);
    expect(q.problem).toBe("provider");
    q.append(OUT.b);
    q.append(OUT.c);
    expect(q.text()).toBe(`${OUT.b} ${OUT.c}`);
    net.answer = ok;
    await pass(5_000);
    expect(q.text()).toBe(`${OUT.a} ${OUT.b} ${OUT.c}`);
  });
});

describe("lo que no se arregla esperando", () => {
  it.each([400, 413, 415, 422])("con %i no reintenta solo: avisa, sigue con lo demás y se puede reintentar", async (status) => {
    const { q, net, say, failures, held } = setup((w, s) => (w === "b" ? fail(status)(w, s) : ok(w, s)));
    say("a", "b", "c");
    await pass(10 * 60_000);
    expect(net.calls.filter((w) => w === "b")).toHaveLength(1);
    expect(failures).toEqual(["reject"]);
    expect([q.failed, q.pending, held()]).toEqual([1, false, 1]);
    expect(q.text()).toBe(`${OUT.a} ${OUT.c}`);
    net.answer = ok;
    q.retry();
    await pass(0);
    expect(q.text()).toBe(`${OUT.a} ${OUT.b} ${OUT.c}`); // en su lugar, no al final
  });

  it("un trozo que hace fallar al servidor no tapa a los demás", async () => {
    const { q, net, say } = setup((w, s) => (w === "b" ? fail(500)(w, s) : ok(w, s)));
    say("a", "b");
    for (let i = 0; i < MAX_STRIKES + 2; i++) {
      await pass(20_000);
      say("c");
    }
    await pass(60_000);
    expect([q.failed, q.pending]).toEqual([1, false]);
    const before = net.calls.length;
    await pass(10 * 60_000);
    expect(net.calls).toHaveLength(before);
  });

  it("apagado, sin permiso o sin consumo del día: no insiste y conserva el audio", async () => {
    for (const [status, code] of [[501], [403], [429, STT_CODE.daily]] as [number, string?][]) {
      const { q, net, say, failures, held } = setup(fail(status, code));
      say("a");
      await pass(5 * 60_000);
      expect(net.calls).toHaveLength(1);
      expect(failures).toEqual(["off"]);
      expect([q.failed, held()]).toEqual([1, 1]);
    }
  });
});

describe("límite por minuto y sesión", () => {
  it("429: espera lo que pide el servidor, aunque vuelva la red", async () => {
    const { q, net, say } = setup(fail(429, undefined, 20));
    say("a", "b");
    await pass(0);
    expect(q.problem).toBe("busy");
    const before = net.calls.length;
    net.answer = ok;
    q.kick();
    await pass(19_000);
    expect(net.calls).toHaveLength(before);
    await pass(1_500);
    expect(q.text()).toBe(`${OUT.a} ${OUT.b}`);
  });

  it("401: nada sale hasta que la persona vuelve a entrar", async () => {
    const { q, net, say, failures } = setup(fail(401, "login"));
    say("a");
    await pass(0);
    expect([q.problem, failures[0]]).toEqual(["session", "session"]);
    net.answer = ok;
    say("b");
    await pass(10 * 60_000);
    expect(net.calls).toEqual(["a"]);
    q.resume();
    await pass(0);
    expect(q.text()).toBe(`${OUT.a} ${OUT.b}`);
  });
});

describe("lo que hace la persona", () => {
  it("si edita el texto, lo que ya veía es suyo y lo pendiente llega después", async () => {
    const { q, net, say } = setup(ok);
    say("a");
    await pass(0);
    net.answer = fail(503);
    say("b");
    await pass(0);
    q.rebase();
    expect(q.text()).toBe("");
    net.answer = ok;
    await pass(5_000);
    expect(q.text()).toBe(OUT.b);
  });

  it("«Dejar así» y cancelar cortan lo que va en camino y liberan la memoria", async () => {
    for (const end of ["drop", "close"] as const) {
      let cut = false;
      const { q, say, held } = setup((w, signal) => (w === "a" ? ok(w, signal) : new Promise((_, no) => signal.addEventListener("abort", () => ((cut = true), no(new Error("corte")))))));
      say("a", "b");
      await pass(0);
      expect(held()).toBe(1);
      q[end]();
      await pass(60_000);
      expect([cut, held(), q.pending]).toEqual([true, 0, false]);
      expect(q.text()).toBe(end === "drop" ? OUT.a : "");
    }
  });

  it("un trozo sin voz no ocupa lugar", async () => {
    const { q, net } = setup(ok);
    q.reserve()(null);
    expect(q.empty).toBe(true);
    expect(net.calls).toEqual([]);
  });
});

describe("lo que espera en la página", () => {
  it("tiene un tope de memoria, el navegador pregunta antes de cerrar y nunca pasa a otra persona", async () => {
    const page = new EventTarget();
    vi.stubGlobal("window", page);
    vi.stubGlobal("fetch", () => new Promise(() => undefined));
    vi.resetModules();
    const store = await import("../client/src/features/chat/dictationStore.js");
    const { LOGIN_EVENT } = await import("../client/src/api.js");
    const asks = () => !page.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    const full = (bytes: number) => {
      const queue = store.newQueue();
      queue.reserve()(new Blob([new Uint8Array(bytes)]));
      return queue;
    };
    expect([store.heldFull(), asks()]).toEqual([false, false]);
    const queue = full(MAX_HELD_BYTES - 1);
    expect([store.heldFull(), asks()]).toEqual([false, true]);
    const other = full(1);
    expect(store.heldFull()).toBe(true);
    other.close();

    page.dispatchEvent(new Event(LOGIN_EVENT));
    store.parkDictation({ owner: "ana", chat: "c1", before: "", after: "", queue });
    expect(queue.problem).toBe("session"); // sin sesión no sale nada
    store.openDictations("ana");
    expect(queue.problem).toBeNull();
    expect(store.takeDictation("c2")).toBeNull();
    store.openDictations("luis");
    expect([store.takeDictation("c1"), store.heldFull(), asks()]).toEqual([null, false, false]);

    const gone = full(10);
    store.parkDictation({ owner: "luis", chat: "c1", before: "", after: "", queue: gone });
    store.forgetDictations("c1"); // borró ese chat
    expect([store.takeDictation("c1"), asks()]).toEqual([null, false]);
  });
});

describe("respuesta de la API", () => {
  const reply = (body: string, status = 200, headers: Record<string, string> = {}) => vi.stubGlobal("fetch", async () => new Response(body, { status, headers }));
  it("una respuesta sin el texto (cortada o de un proxy) no se da por transcrita", async () => {
    for (const body of ["<html>Entrando…</html>", '{"te', "{}"]) {
      reply(body);
      await expect(transcribe(new Blob(["a"]))).rejects.toMatchObject({ status: 0 });
    }
    reply('{"text":""}');
    expect(await transcribe(new Blob(["a"]))).toBe(""); // silencio: es una respuesta válida
  });
  it("lleva el código y la espera que pide el servidor", async () => {
    reply('{"error":"x","code":"y"}', 429, { "retry-after": "12" });
    await expect(transcribe(new Blob(["a"]))).rejects.toMatchObject({ status: 429, code: "y", retryAfter: 12 });
  });
});
