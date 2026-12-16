/** Google Chat por el enlace de un espacio: solo esa dirección, con el nombre de la persona, sin la llave en ningún archivo. */
import { mkdir, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatWebhook, chatWebhookUrl, postToSpace } from "../agent/lib/chat/webhook.js";
import { runChatCommand } from "../agent/lib/cli/chatCmd.js";
import { argvHelpers } from "../agent/lib/cli/args.js";
import { tempDir } from "./support/tempDir.js";

const KEY = "llave-" + "secreta-123";
const URL_OK = `https://chat.googleapis.com/v1/spaces/AAAA/messages?key=${KEY}&token=t-${KEY}`;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

async function chat(dataDir: string, sub: string, ...args: string[]) {
  let out = "";
  vi.spyOn(process.stdout, "write").mockImplementation((s) => ((out += String(s)), true));
  vi.spyOn(console, "log").mockImplementation((s) => void (out += String(s)));
  await runChatCommand(sub, argvHelpers(args), dataDir);
  vi.restoreAllMocks();
  return JSON.parse(out) as Record<string, unknown>;
}

describe("enlace del espacio", () => {
  it("solo acepta https://chat.googleapis.com", () => {
    expect(chatWebhookUrl(URL_OK)).toBe(URL_OK);
    for (const bad of ["http://chat.googleapis.com/v1/spaces/A/messages", "https://chat.googleapis.com.evil.co/v1/spaces/A/messages", "https://x@chat.googleapis.com/v1/spaces/A/messages", "https://chat.googleapis.com:8443/v1/spaces/A/messages", "https://chat.googleapis.com/v1/spaces/A", "nada"]) expect(chatWebhookUrl(bad), bad).toBeNull();
    expect(chatWebhook({ LINKY_CHAT_WEBHOOK: "https://evil.co" })).toBeNull();
  });

  it("borrador con el nombre, envío con la huella aprobada, y un envío incierto no se repite hasta que la persona mire", async () => {
    const dataDir = await tempDir("linky-chat-enlace-");
    await mkdir(dataDir, { recursive: true });
    vi.stubEnv("LINKY_CHAT_WEBHOOK", URL_OK);
    vi.stubEnv("LINKY_CHAT_SPACE", "Equipo de Datos");
    vi.stubEnv("LINKY_CHAT_AUTHOR", "Ana Pérez");
    const sent: Array<{ url: string; text: string }> = [];
    let status = 200;
    vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
      sent.push({ url, text: (JSON.parse(init.body) as { text: string }).text });
      if (status === 0) throw new TypeError("fetch failed");
      return new Response("{}", { status });
    });

    const d = await chat(dataDir, "draft", "--text", "Inicio de jornada");
    expect(d).toMatchObject({ destino: "Equipo de Datos", mostrarAlUsuario: "*Ana Pérez*\nInicio de jornada" });
    await expect(runChatCommand("send", argvHelpers(["--approve", "--snapshot", "otro"]), dataDir)).rejects.toThrow(/no coincide/);
    expect(sent).toEqual([]);
    expect(await chat(dataDir, "send", "--approve", "--snapshot", String(d.snapshotHash))).toMatchObject({ ok: true });
    expect(sent).toEqual([{ url: URL_OK, text: "*Ana Pérez*\nInicio de jornada" }]);
    await expect(runChatCommand("send", argvHelpers(["--approve", "--snapshot", String(d.snapshotHash)]), dataDir)).rejects.toThrow(/ya se envió/);

    status = 0;
    const d2 = await chat(dataDir, "draft", "--text", "Cierre de jornada");
    expect(await chat(dataDir, "send", "--approve", "--snapshot", String(d2.snapshotHash))).toMatchObject({ ok: false, siguiente: expect.stringMatching(/Mira el espacio/) });
    await expect(runChatCommand("send", argvHelpers(["--approve", "--snapshot", String(d2.snapshotHash)]), dataDir)).rejects.toThrow(/incierto/);
    expect(await chat(dataDir, "reconcile")).toMatchObject({ ok: false, inciertos: [{ id: d2.snapshotHash }] });
    expect(await chat(dataDir, "reconcile", "--seen", "no")).toMatchObject({ ok: true, conciliados: [{ estado: "not_sent" }] });
    status = 200;
    expect(await chat(dataDir, "send", "--approve", "--snapshot", String(d2.snapshotHash))).toMatchObject({ ok: true });

    await expect(runChatCommand("read", argvHelpers([]), dataDir)).rejects.toThrow(/solo puede enviar/);
    for (const f of await readdir(dataDir)) expect(await readFile(path.join(dataDir, f), "utf8")).not.toContain(KEY);
  });

  it("un enlace borrado se dice claro; una caída de Google queda incierta", async () => {
    const reply = (s: number) => (async () => new Response("", { status: s })) as unknown as typeof fetch;
    expect(await postToSpace(URL_OK, "x", reply(404))).toMatchObject({ estado: "no_enviado", motivo: expect.stringMatching(/Conectores › Google Chat/) });
    expect(await postToSpace(URL_OK, "x", reply(503))).toMatchObject({ estado: "incierto" });
  });
});
