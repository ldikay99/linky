/**
 * Chats que siguen trabajando: el turno corre en el servidor y no depende de la pestaña. Con el servidor real escuchando
 * y un modelo simulado que escribe cuando la prueba se lo pide.
 */
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { MSG } from "../shared/messages.js";
import type { ConversationSummary, StreamEvent, UiMessage } from "../shared/protocol.js";
import { INTERRUPTED_NOTICE, STOPPED_NOTICE } from "../server/chat/engine.js";
import { SESSION_COOKIE } from "../server/security/auth.js";
import { applyEvent } from "../client/src/state/chatEvents.js";
import { steppedAi } from "./e2e/turns.js";
import { FAST, HOST, ORIGIN, addMember, bootstrapAdmin, makeApp, type App, type Browser } from "./harness.js";

const closing: App[] = [];
afterEach(async () => {
  for (const a of closing.splice(0)) await a.app.close();
});

/** Un servidor con dos personas; cada turno del modelo queda en `turns` para que la prueba decida qué escribe. */
async function world() {
  const { ai, turns } = steppedAi();
  const a = await makeApp("sqlite", "multi", {}, FAST, true, { ai });
  closing.push(a);
  const admin = await bootstrapAdmin(a);
  const { browser: ana, user: anaUser } = await addMember(a, admin, "ana@empresa.co", "Ana", "203.0.113.21");
  const { browser: luis } = await addMember(a, admin, "luis@empresa.co", "Luis", "203.0.113.22");
  await a.app.listen({ host: "127.0.0.1", port: 0 });
  return { a, ana, anaUser, luis, turns };
}

const until = async (what: string, ok: () => boolean | Promise<boolean>, ms = 8_000) => {
  const limit = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > limit) throw new Error(`No pasó: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

/** Una pestaña: abre una conexión SSE de verdad, aplica los eventos como la interfaz y se puede cerrar. */
function tab(a: App, b: Browser, method: "GET" | "POST", url: string, body?: unknown) {
  const { port } = a.app.server.address() as AddressInfo;
  const payload = body ? JSON.stringify(body) : undefined;
  const req = request({
    host: "127.0.0.1",
    port,
    method,
    path: url,
    headers: { host: HOST, cookie: `${SESSION_COOKIE}=${b.sid}`, ...(payload ? { origin: ORIGIN, "x-linky-csrf": b.csrf, "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}) },
  });
  const t = { events: [] as StreamEvent[], messages: [] as UiMessage[], done: false, close: () => void req.destroy() };
  let buffer = "";
  req.on("error", () => undefined);
  req.on("response", (res) => {
    res.setEncoding("utf8");
    res.on("error", () => undefined);
    res.on("data", (chunk: string) => {
      buffer += chunk;
      for (let k = buffer.indexOf("\n\n"); k >= 0; k = buffer.indexOf("\n\n")) {
        const line = buffer.slice(0, k);
        buffer = buffer.slice(k + 2);
        if (!line.startsWith("data: ")) continue;
        const e = JSON.parse(line.slice(6)) as StreamEvent;
        t.events.push(e);
        t.messages = applyEvent(t.messages, e);
        if (e.type === "done") t.done = true;
      }
    });
  });
  req.end(payload);
  return t;
}

const lastText = (ms: UiMessage[]) => (ms.at(-1)?.parts ?? []).filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("");
const notices = (ms: UiMessage[]) => ms.flatMap((m) => m.parts ?? []).filter((p) => p.type === "notice").map((p) => (p as { text: string }).text);

async function startChat(w: Awaited<ReturnType<typeof world>>, who: Browser, text: string) {
  const n = w.turns.length;
  const t = tab(w.a, who, "POST", "/api/chat", { kind: "message", text, attachmentIds: [] });
  await until("el turno empieza", () => w.turns.length > n && t.events.some((e) => e.type === "conversation"));
  const id = (t.events.find((e) => e.type === "conversation") as { id: string }).id;
  return { t, id, turn: w.turns[n] };
}

describe("chats que siguen trabajando", () => {
  it("cerrar la pestaña no corta el turno y al volver se ve lo escrito y lo que falta, sin huecos ni repetidos", async () => {
    const w = await world();
    const { t, id, turn } = await startChat(w, w.ana, "revisa mi día");
    turn.say("Uno, ");
    await until("llega el primer texto", () => lastText(t.messages) === "Uno, ");
    t.close();
    await new Promise((r) => setTimeout(r, 150));
    turn.say("dos, ");
    await new Promise((r) => setTimeout(r, 50));
    expect(turn.aborted).toBe(false);

    // Otra pestaña (o la misma, recargada) ve que trabaja, recibe lo que va y sigue en vivo.
    expect((await w.ana.req("GET", "/api/chat/working")).body).toEqual({ ids: [id] });
    const list = (await w.ana.req("GET", "/api/conversations")).raw;
    expect((JSON.parse(list) as ConversationSummary[])[0]).toMatchObject({ id, working: true, title: "revisa mi día" });
    const open = await w.ana.req("GET", `/api/conversations/${id}`);
    expect(open.body).toMatchObject({ working: true });
    expect(lastText(open.body.messages as UiMessage[])).toBe("Uno, dos, ");
    const back = tab(w.a, w.ana, "GET", `/api/conversations/${id}/stream`);
    await until("llega la conversación como va", () => back.events[0]?.type === "snapshot");
    turn.say("tres.");
    turn.end();
    await until("termina", () => back.done);
    expect(back.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(lastText(back.messages)).toBe("Uno, dos, tres.");

    const saved = (await w.a.store.conversation(w.anaUser.id, id))!;
    expect(lastText(saved.transcript)).toBe("Uno, dos, tres.");
    expect(saved.transcript.at(-1)).not.toHaveProperty("live");
    expect(notices(saved.transcript)).toEqual([]);
    await until("deja de trabajar", async () => ((await w.ana.req("GET", "/api/chat/working")).body.ids as string[]).length === 0);

    // Volver cuando ya terminó: la conversación guardada y fin.
    const late = tab(w.a, w.ana, "GET", `/api/conversations/${id}/stream`);
    await until("responde y termina", () => late.done);
    expect(lastText(late.messages)).toBe("Uno, dos, tres.");
  });

  it("hasta 3 trabajando a la vez por persona: el cuarto se rechaza sin dejar un chat vacío y otra persona no se afecta", async () => {
    const w = await world();
    const chats = [];
    for (const q of ["uno", "dos", "tres"]) chats.push(await startChat(w, w.ana, q));
    const fourth = await w.ana.req("POST", "/api/chat", { kind: "message", text: "cuatro", attachmentIds: [] });
    expect(fourth).toMatchObject({ status: 409, body: { error: MSG.tooManyWorking(3) } });
    expect(await w.a.store.listConversations(w.anaUser.id)).toHaveLength(3);
    // El mismo chat tampoco recibe otro mensaje mientras trabaja.
    expect((await w.ana.req("POST", "/api/chat", { kind: "message", conversationId: chats[0].id, text: "otro", attachmentIds: [] })).body.error).toBe(MSG.busyConversation);
    const other = await startChat(w, w.luis, "hola");
    other.turn.end();

    chats[1].turn.say("listo");
    chats[1].turn.end();
    await until("uno termina", () => chats[1].t.done);
    const again = await startChat(w, w.ana, "cuatro");
    for (const c of [chats[0], chats[2], again]) c.turn.end();
    await until("todos terminan", () => [chats[0].t, chats[2].t, again.t, other.t].every((t) => t.done));
  });

  it("Detener corta el turno, guarda lo escrito y el siguiente mensaje conserva el contexto", async () => {
    const w = await world();
    const { t, id, turn } = await startChat(w, w.ana, "cuéntame");
    turn.say("Iba por aquí");
    await until("llega el texto", () => lastText(t.messages) === "Iba por aquí");
    expect((await w.ana.req("POST", `/api/conversations/${id}/stop`)).body).toEqual({ ok: true, stopped: true });
    await until("termina", () => t.done);
    expect(turn.aborted).toBe(true);
    expect(notices(t.messages)).toEqual([STOPPED_NOTICE]);
    const saved = (await w.a.store.conversation(w.anaUser.id, id))!;
    expect(lastText(saved.transcript)).toBe("Iba por aquí");
    expect(JSON.stringify(saved.history.messages.at(-1))).toContain("Iba por aquí");
    expect((await w.ana.req("POST", `/api/conversations/${id}/stop`)).body).toEqual({ ok: true, stopped: false });
  });

  it("nadie ve, sigue ni detiene el chat de otra persona", async () => {
    const w = await world();
    const { t, id, turn } = await startChat(w, w.ana, "privado");
    expect((await w.luis.req("GET", `/api/conversations/${id}`)).status).toBe(404);
    expect((await w.luis.req("GET", `/api/conversations/${id}/stream`)).status).toBe(404);
    expect((await w.luis.req("POST", `/api/conversations/${id}/stop`)).status).toBe(404);
    expect((await w.luis.req("DELETE", `/api/conversations/${id}`)).status).toBe(404);
    expect((await w.luis.req("GET", "/api/chat/working")).body).toEqual({ ids: [] });
    expect(turn.aborted).toBe(false);
    turn.end();
    await until("termina", () => t.done);
  });

  it("borrar un chat que trabaja lo detiene y no deja nada guardado", async () => {
    const w = await world();
    const { t, id, turn } = await startChat(w, w.ana, "bórrame");
    turn.say("texto");
    await until("llega el texto", () => lastText(t.messages) === "texto");
    expect((await w.ana.req("DELETE", `/api/conversations/${id}`)).status).toBe(200);
    expect(turn.aborted).toBe(true);
    expect(await w.a.store.conversation(w.anaUser.id, id)).toBeNull();
    expect(await w.a.store.countMemories(w.anaUser.id, "chunk")).toBe(0);
  });

  it("apagar el servidor guarda lo que iba y avisa; un corte sin aviso también queda cerrado al abrir el chat", async () => {
    const w = await world();
    const { t, id, turn } = await startChat(w, w.ana, "larga");
    turn.say("A medias");
    await until("llega el texto", () => lastText(t.messages) === "A medias");
    // Como si el proceso hubiera muerto: lo guardado a mitad queda marcado como «en curso».
    const c = (await w.a.store.conversation(w.anaUser.id, id))!;
    expect(c.transcript.map((m) => m.role)).toEqual(["user"]); // el mensaje de la persona ya está guardado
    const crashed = await w.a.store.createConversation(w.anaUser.id, "Cortada");
    await w.a.store.saveConversation(w.anaUser.id, crashed, {
      transcript: [...c.transcript, { id: "x", role: "assistant", createdAt: 1, live: true, parts: [{ type: "text", text: "quedé" }] }],
      history: c.history,
    });
    const opened = (await w.ana.req("GET", `/api/conversations/${crashed}`)).body.messages as UiMessage[];
    expect(notices(opened)).toEqual([INTERRUPTED_NOTICE]);

    const saved: UiMessage[][] = [];
    const save = w.a.store.saveConversation.bind(w.a.store);
    w.a.store.saveConversation = async (u, i, d) => {
      saved.push(structuredClone(d.transcript));
      return save(u, i, d);
    };
    closing.splice(closing.indexOf(w.a), 1);
    await w.a.app.close();
    expect(turn.aborted).toBe(true);
    expect(lastText(saved.at(-1)!)).toBe("A medias");
    expect(notices(saved.at(-1)!)).toEqual([INTERRUPTED_NOTICE]);
  });
});
