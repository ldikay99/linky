/** Conciliación de envíos inciertos a Google Chat con un doble de la lectura del chat: nunca publica. Sin red. */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { reconcileChatSends, type ReadChat } from "../agent/lib/chat/reconcile.js";
import { appendSentLog, loadSentLog, sentLogPath, uncertainChatSends } from "../agent/lib/chat/sentLog.js";
import { TOOLS } from "../agent/lib/mcp/tools.js";
import { tempDir } from "./support/tempDir.js";

const CHAT = "https://chat.google.com/room/AAAAdemo";
const TEXT = "Inicio de jornada\n- Publicar tablero de indicadores (#4103)\n- Revisar consultas del área";
const at = "2026-11-24T13:00:00.000Z";

/** Doble de `chat read`: mensajes por conversación, o un error; registra qué se leyó. */
function chat(messages: Record<string, string[] | Error>) {
  const reads: string[] = [];
  const read: ReadChat = async (url) => {
    reads.push(url);
    const m = messages[url];
    if (m instanceof Error) throw m;
    return m ?? [];
  };
  return { read, reads };
}

describe("chat reconcile", () => {
  it("publicado → sent (sin texto guardado); no publicado → not_sent; lectura fallida o vacía → sigue incierto", async () => {
    const dataDir = await tempDir("linky-chat-");
    const otro = "https://chat.google.com/room/BBBBdemo";
    const caido = "https://chat.google.com/room/CCCCdemo";
    await appendSentLog({ snapshotHash: "h-publicado", status: "unknown", at, targetUrl: CHAT, text: TEXT, matchesBefore: 0 }, dataDir);
    await appendSentLog({ snapshotHash: "h-no-publicado", status: "unknown", at, targetUrl: otro, text: "Cierre de jornada\n- Nada entregado hoy", matchesBefore: 0 }, dataDir);
    await appendSentLog({ snapshotHash: "h-lectura-fallida", status: "unknown", at, targetUrl: caido, text: TEXT }, dataDir);
    await appendSentLog({ snapshotHash: "h-ya-enviado", status: "sent", at, targetUrl: CHAT }, dataDir);
    expect(await uncertainChatSends(dataDir)).toBe(3);

    const { read, reads } = chat({
      [CHAT]: ["Buenos días", "Inicio de jornada\n- Publicar tablero de indicadores (#4103)\n- Revisar consultas del área"],
      [otro]: ["Cierre de ayer: sin novedades"],
      [caido]: new Error("No hay sesión de Google en el perfil de Linky."),
    });
    const r = await reconcileChatSends({ read, dataDir });
    expect(r.ok).toBe(false);
    expect(r.conciliados).toEqual([
      { id: "h-publicado", estado: "sent", destino: CHAT },
      { id: "h-no-publicado", estado: "not_sent", destino: otro },
    ]);
    expect(r.inciertos).toEqual([{ id: "h-lectura-fallida", error: "No se pudo leer el chat: No hay sesión de Google en el perfil de Linky.", siguiente: "npm run linky -- doctor" }]);
    expect(reads.sort()).toEqual([CHAT, caido, otro].sort());

    const log = await loadSentLog(dataDir);
    expect(log.find((e) => e.snapshotHash === "h-publicado")).toMatchObject({ status: "sent", targetUrl: CHAT });
    expect(log.find((e) => e.snapshotHash === "h-no-publicado")?.status).toBe("not_sent");
    expect(log.find((e) => e.snapshotHash === "h-lectura-fallida")?.status).toBe("unknown");
    // El texto solo se guarda mientras el envío está incierto.
    expect(await readFile(sentLogPath(dataDir), "utf8")).not.toMatch(/Nada entregado hoy/);
    expect(await uncertainChatSends(dataDir)).toBe(1);

    // Una lectura que no trae mensajes (p. ej. la UI cambió) no basta para decir "no se publicó".
    const empty = await reconcileChatSends({ read: chat({ [caido]: [] }).read, dataDir });
    expect(empty.inciertos[0]).toMatchObject({ id: "h-lectura-fallida", error: expect.stringMatching(/no trajo mensajes/) });
    expect(await uncertainChatSends(dataDir)).toBe(1);
  });

  it("cuenta contra los mensajes iguales que ya había antes de publicar; --id concilia solo ese envío", async () => {
    const dataDir = await tempDir("linky-chat-");
    await appendSentLog({ snapshotHash: "h-repetido", status: "unknown", at, targetUrl: CHAT, text: TEXT, matchesBefore: 1 }, dataDir);
    await appendSentLog({ snapshotHash: "h-otro", status: "unknown", at, targetUrl: CHAT, text: "Cierre de jornada\n- Tablero publicado" }, dataDir);
    // El mismo inicio ya estaba una vez antes de publicar: con una sola copia, no se publicó.
    const one = await reconcileChatSends({ read: chat({ [CHAT]: [TEXT] }).read, id: "h-repetido", dataDir });
    expect(one.conciliados).toEqual([{ id: "h-repetido", estado: "not_sent", destino: CHAT }]);
    expect((await loadSentLog(dataDir)).find((e) => e.snapshotHash === "h-otro")?.status).toBe("unknown");
  });

  it("registros anteriores sin texto: usa el borrador con la misma huella; sin él sigue incierto con el comando que sigue", async () => {
    const dataDir = await tempDir("linky-chat-");
    await appendSentLog({ snapshotHash: "h-viejo", status: "unknown", at }, dataDir);
    const sin = await reconcileChatSends({ read: chat({}).read, dataDir });
    expect(sin.inciertos).toEqual([{ id: "h-viejo", error: expect.stringMatching(/borrador/), siguiente: "npm run linky -- chat reconcile --id h-viejo --draft <borrador>" }]);

    const draftFile = path.join(dataDir, "last-chat-draft.json");
    await writeFile(draftFile, JSON.stringify({ text: TEXT, targetUrl: CHAT, snapshotHash: "h-viejo", createdAt: at }));
    const con = await reconcileChatSends({ read: chat({ [CHAT]: [TEXT] }).read, draftFile, dataDir });
    expect(con.conciliados).toEqual([{ id: "h-viejo", estado: "sent", destino: CHAT }]);
    expect(await uncertainChatSends(dataDir)).toBe(0);
  });

  it("MCP: chat_reconcile con la misma semántica que el CLI", () => {
    const t = TOOLS.find((x) => x.name === "chat_reconcile")!;
    expect(t.toArgs({})).toEqual(["chat", "reconcile"]);
    expect(t.toArgs({ id: "h-1" })).toEqual(["chat", "reconcile", "--id=h-1"]);
    expect(t.browser).toBe(true);
  });
});
