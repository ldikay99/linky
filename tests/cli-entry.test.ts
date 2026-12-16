import { statSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { lastGoogleSession, rememberGoogleSession } from "../agent/lib/browser/googleState.js";
import { runDoctor } from "../agent/lib/cli/doctorCmd.js";
import { cliEntry } from "../agent/lib/mcp/cliEntry.js";
import { runCli } from "../agent/lib/mcp/server.js";

describe("arranque del CLI para el MCP y la web", () => {
  it("se compila una vez, se reutiliza y responde igual que con tsx", async () => {
    const [file, ...rest] = await cliEntry();
    expect(rest).toEqual([]); // sin tsx ni compilación en cada llamada
    expect(file).toMatch(/cli-[0-9a-f]{16}\.cjs$/);
    const built = statSync(file).mtimeMs;
    expect(await cliEntry()).toEqual([file]);
    const env = { LINKY_DATA_DIR: await mkdtemp(path.join(tmpdir(), "linky-entrada-")), LINKY_SECRET_BACKEND: "vault" };
    const r = await runCli(["chat", "status"], 60_000, { env });
    expect(JSON.parse(r.stdout)).toHaveProperty("config");
    expect(statSync(file).mtimeMs).toBe(built);
  }, 90_000);

  it("una llamada ya cancelada no arranca nada", async () => {
    expect(await runCli(["chat", "status"], 60_000, { signal: AbortSignal.abort() })).toEqual({ code: null, stdout: "", stderr: "", timedOut: false });
  });
});

describe("sesión de Google sin abrir el navegador", () => {
  it("doctor --no-browser dice lo último que se vio; si nunca se ha visto, no afirma nada", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "linky-google-"));
    const google = async () => (await runDoctor({ dataDir, skipBrowser: true })).checks.find((c) => c.area === "google");
    expect(await google()).toBeUndefined();
    await rememberGoogleSession(true, dataDir);
    expect(await google()).toMatchObject({ ok: true });
    await rememberGoogleSession(false, dataDir);
    expect(await google()).toMatchObject({ ok: false, fix: expect.stringContaining("google login") });
    await writeFile(path.join(dataDir, "google-session.json"), "{roto");
    expect(await lastGoogleSession(dataDir)).toBeNull();
  }, 90_000);
});
