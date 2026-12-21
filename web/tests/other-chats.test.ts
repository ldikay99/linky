/**
 * Memoria por persona entre chats: los recuerdos se guardan, cambian y borran mientras se conversa, y lo que se habló en otro
 * chat se encuentra y se trae con su enlace. Nunca lo de otra persona, ni siquiera sabiendo su id, ni siquiera un admin.
 */
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { NoticePart, StreamEvent } from "../shared/protocol.js";
import type { Ai } from "../server/ai/providers.js";
import { createMemory, shortId } from "../server/memory/memory.js";
import { readOtherChat, searchEverywhere } from "../server/memory/otherChats.js";
import { FAST, addMember, bootstrapAdmin, makeApp, type Browser } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas, openTestStore } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);
const TZ = "America/Bogota";

describe.each(BACKENDS)("recuerdos que cambian (%s)", (backend) => {
  it("cambia el mismo recuerdo, deja de encontrarse como estaba y queda como el más reciente", async () => {
    const { store } = await openTestStore(backend);
    const u = await store.createUser("Ana", "ana@empresa.co", "usuario");
    const memory = createMemory(store, null);
    const { id } = await memory.remember(u.id, "Las Tasks llevan la etiqueta ROJO");
    await memory.remember(u.id, "Prefiere respuestas cortas");
    expect(await memory.change(u.id, shortId(id!), "Las Tasks llevan la etiqueta VERDE")).toMatchObject({ ok: true, id, before: "Las Tasks llevan la etiqueta ROJO" });
    expect((await store.memories(u.id, "fact")).map((f) => f.text).sort()).toEqual(["Las Tasks llevan la etiqueta VERDE", "Prefiere respuestas cortas"]);
    expect(await memory.search(u.id, "rojo")).toEqual([]);
    expect((await memory.search(u.id, "verde"))[0].id).toBe(id);
    expect(await memory.remember(u.id, "las tasks llevan la etiqueta verde")).toMatchObject({ duplicate: true, id });
    expect(await memory.change(u.id, shortId(id!), "mi contraseña: Sup3rSecreta")).toMatchObject({ ok: false, reason: "secreto" });
  });

  it("avisa de los parecidos, borra uno solo y nunca toca los de otra persona", async () => {
    const { store } = await openTestStore(backend);
    const [ana, luis] = [await store.createUser("Ana", "ana@empresa.co", "usuario"), await store.createUser("Luis", "luis@empresa.co", "admin")];
    const memory = createMemory(store, null);
    const a = await memory.remember(ana.id, "Almuerza de 12:00 a 13:00 todos los días");
    expect((await memory.remember(ana.id, "Almuerza de 13:00 a 14:00 los viernes")).similar).toEqual([{ id: a.id, text: "Almuerza de 12:00 a 13:00 todos los días" }]);
    for (const id of [a.id!, shortId(a.id!)]) {
      expect(await memory.change(luis.id, id, "otro texto cualquiera")).toMatchObject({ ok: false });
      expect(await memory.forget(luis.id, id)).toBeNull();
    }
    expect(await store.updateFact(luis.id, a.id!, "robado", null)).toBe(false);
    expect(await memory.forget(ana.id, "")).toBeNull(); // un id incompleto no borra nada
    expect(await memory.forget(ana.id, shortId(a.id!))).toBe("Almuerza de 12:00 a 13:00 todos los días");
    expect((await store.memories(ana.id, "fact")).map((f) => f.text)).toEqual(["Almuerza de 13:00 a 14:00 los viernes"]);
  });

  it("lo hablado en otro chat se encuentra con su título y se trae; el de otra persona no existe", async () => {
    const { store } = await openTestStore(backend);
    const [ana, luis] = [await store.createUser("Ana", "ana@empresa.co", "usuario"), await store.createUser("Luis", "luis@empresa.co", "admin")];
    const memory = createMemory(store, null);
    const talk = async (u: typeof ana, title: string, turns: Array<[string, string]>) => {
      const id = await store.createConversation(u.id, title);
      const transcript = turns.flatMap(([asked, said], i) => [
        { id: `${i}a`, role: "user" as const, createdAt: Date.now(), text: asked },
        { id: `${i}b`, role: "assistant" as const, createdAt: Date.now(), parts: [{ type: "text" as const, text: said }] },
      ]);
      await store.saveConversation(u.id, id, { transcript, history: { messages: [], previews: {} } });
      for (const [asked, said] of turns) await memory.indexTurn(u.id, id, asked, said);
      return id;
    };
    const old = await talk(ana, "Tablero de ventas", [
      ["¿con quién quedó la revisión del tablero?", "La revisión del tablero quedó con Marcela para el jueves."],
      ["ponle color azul al encabezado", "El encabezado quedó azul."],
    ]);
    const theirs = await talk(luis, "Tablero privado", [["¿con quién quedó la revisión del tablero?", "La revisión del tablero quedó con Ramiro, es confidencial."]]);
    const current = await talk(ana, "Nuevo", [["hola", "Hola, ¿en qué te ayudo hoy?"]]);

    const found = await searchEverywhere(memory, store, ana.id, "revisión del tablero", { current, timeZone: TZ });
    expect(found).toContain(`chat «Tablero de ventas» ${shortId(old)}`);
    expect(found).toContain("Marcela");
    expect(found).not.toMatch(/Ramiro|privado/);

    const got = (await readOtherChat(store, ana.id, shortId(old), "revisión del tablero", { current, timeZone: TZ }))!;
    expect(got).toMatchObject({ id: old, title: "Tablero de ventas" });
    expect(got.text).toContain("Marcela");
    expect(got.text).not.toContain("encabezado quedó azul"); // solo lo que se buscó
    expect((await readOtherChat(store, ana.id, old, "algo que no se habló nunca", { current, timeZone: TZ }))!.text).toContain("azul"); // sin parecido, lo último
    for (const id of [theirs, shortId(theirs), current, "", "a"]) expect(await readOtherChat(store, ana.id, id, "tablero", { current, timeZone: TZ })).toBeNull();
    for (const id of [old, shortId(old)]) expect(await readOtherChat(store, luis.id, id, "tablero", { current: theirs, timeZone: TZ })).toBeNull();
    await store.deleteConversation(ana.id, old);
    expect(await searchEverywhere(memory, store, ana.id, "revisión del tablero", { current, timeZone: TZ })).not.toContain("Marcela");
  });
});

describe("desde el chat, con varias personas a la vez", () => {
  const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
  const finish = (r: string) => ({ type: "finish", finishReason: { unified: r, raw: r }, usage });
  let n = 0;
  const call = (toolName: string, input: unknown) => [{ type: "tool-call", toolCallId: `c${++n}`, toolName, input: JSON.stringify(input) }, finish("tool-calls")];
  const say = (t: string) => [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: t }, { type: "text-end", id: "t" }, finish("stop")];
  type Prompt = Array<{ role: string; content: string | Array<{ type: string; text?: string; toolName?: string; output?: { value?: string } }> }>;

  it("cada quien encuentra lo suyo, con el enlace a su chat, y un id ajeno no abre nada", async () => {
    const prompts: string[] = [];
    const model = new MockLanguageModelV4({
      doStream: async ({ prompt }) => {
        const p = prompt as unknown as Prompt;
        prompts.push(JSON.stringify(p));
        const last = p.findLastIndex((m) => m.role === "user");
        const asked = (p[last].content as Array<{ text?: string }>)[0].text ?? "";
        const done = p.slice(last).flatMap((m) => (m.role === "tool" ? (m.content as Array<{ toolName?: string; output?: { value?: string } }>) : []));
        const out = (name: string) => done.find((d) => d.toolName === name)?.output?.value;
        const dato = /^anota: (.*)$/.exec(asked)?.[1];
        const ajeno = /^abre (\S+)$/.exec(asked)?.[1];
        const parts = dato
          ? say(`Anotado: ${dato}`)
          : ajeno
            ? out("otro_chat") ? say(out("otro_chat")!) : call("otro_chat", { chat: ajeno, consulta: "clave del proyecto" })
            : !out("memoria_buscar")
              ? call("memoria_buscar", { consulta: "clave del proyecto" })
              : !out("otro_chat")
                ? call("otro_chat", { chat: /» ([0-9a-f]{8}) /.exec(out("memoria_buscar")!)?.[1] ?? "", consulta: "clave del proyecto" })
                : say(/La clave del proyecto es \w+/.exec(out("otro_chat")!)?.[0] ?? "no está");
        return { stream: new ReadableStream({ start: (c) => (parts.forEach((x) => c.enqueue(x)), c.close()) }) } as never;
      },
    });
    const ai: Ai = { status: { configured: true, provider: "anthropic", model: "mock" }, model, transcriber: null, embedder: null, problem: null };
    const a = await makeApp("sqlite", "multi", {}, FAST, true, { ai });
    try {
      const admin = await bootstrapAdmin(a);
      const people = [{ b: admin, word: "ADMIN" }];
      for (let i = 0; i < 5; i++) people.push({ b: (await addMember(a, admin, `m${i}@empresa.co`, `Persona ${i}`, `203.0.113.${40 + i}`)).browser, word: `CLAVE${i}` });
      const chat = (b: Browser, text: string) => b.req("POST", "/api/chat", { kind: "message", text, attachmentIds: [] });
      const idOf = (ev: StreamEvent[]) => (ev.find((e) => e.type === "conversation") as { id: string }).id;
      const textOf = (ev: StreamEvent[]) => ev.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("");
      const ids = await Promise.all(people.map(async ({ b, word }) => idOf((await chat(b, `anota: La clave del proyecto es ${word}`)).events)));
      await new Promise((r) => setTimeout(r, 300)); // el turno se indexa por detrás
      await Promise.all(
        people.map(async ({ b, word }, i) => {
          const r = await chat(b, "necesito lo del proyecto que vimos antes");
          expect(textOf(r.events)).toBe(`La clave del proyecto es ${word}`);
          const link = r.events.flatMap((e) => (e.type === "part" && e.part.type === "notice" ? [e.part as NoticePart] : []));
          expect(link).toEqual([expect.objectContaining({ action: "open-chat", chatId: ids[i], text: expect.stringContaining("«anota: La clave") })]);
          const other = await chat(b, `abre ${ids[(i + 1) % ids.length]}`);
          expect(textOf(other.events)).toMatch(/^ERROR: [\s\S]*No hay otro chat/);
          expect(other.events.some((e) => e.type === "part" && e.part.type === "notice")).toBe(false);
        }),
      );
      // Ninguna petición al modelo llevó la clave de dos personas.
      for (const p of prompts) expect(new Set(p.match(/CLAVE\d|ADMIN\b/g) ?? []).size).toBeLessThanOrEqual(1);
    } finally {
      await a.app.close();
    }
  }, 120_000);

  it("guarda, cambia y olvida una preferencia en la misma conversación, y la siguiente ya la trae", async () => {
    const seen: string[] = [];
    const model = new MockLanguageModelV4({
      doStream: async ({ prompt }) => {
        const p = prompt as unknown as Prompt;
        const system = p.filter((m) => m.role === "system").map((m) => String(m.content)).join("\n");
        seen.push(system);
        const last = p.findLastIndex((m) => m.role === "user");
        const asked = (p[last].content as Array<{ text?: string }>)[0].text ?? "";
        const id = /- \[([0-9a-f]{8})\]/.exec(system)?.[1];
        const parts = p.slice(last).some((m) => m.role === "tool") ? say("Hecho.") : asked === "guarda" ? call("memoria_guardar", { texto: "Prefiere tablas" }) : asked === "cambia" ? call("memoria_guardar", { texto: "Prefiere listas cortas", reemplaza: id }) : asked === "olvida" ? call("memoria_borrar", { id }) : say("Hola.");
        return { stream: new ReadableStream({ start: (c) => (parts.forEach((x) => c.enqueue(x)), c.close()) }) } as never;
      },
    });
    const ai: Ai = { status: { configured: true, provider: "anthropic", model: "mock" }, model, transcriber: null, embedder: null, problem: null };
    const a = await makeApp("sqlite", "multi", {}, FAST, true, { ai });
    try {
      const admin = await bootstrapAdmin(a);
      const { browser: b } = await addMember(a, admin, "ana@empresa.co", "Ana");
      const facts = async () => ((await b.req("GET", "/api/memory")).body.facts as Array<{ text: string }>).map((f) => f.text);
      const ask = async (text: string) => (await b.req("POST", "/api/chat", { kind: "message", text, attachmentIds: [] })).events;
      await ask("guarda");
      expect(await facts()).toEqual(["Prefiere tablas"]);
      const changed = await ask("cambia");
      expect(JSON.stringify(changed)).toContain("Antes: Prefiere tablas");
      expect(await facts()).toEqual(["Prefiere listas cortas"]);
      await ask("otro chat");
      expect(seen.at(-1)).toContain("Prefiere listas cortas");
      await ask("olvida");
      expect(await facts()).toEqual([]);
      await ask("otro más");
      expect(seen.at(-1)).not.toContain("Prefiere listas cortas");
    } finally {
      await a.app.close();
    }
  }, 120_000);
});
