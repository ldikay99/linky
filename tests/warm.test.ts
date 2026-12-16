/**
 * Procesos calientes del CLI: el estado de una llamada no pasa a la siguiente ni a otra persona, uno que falla se reemplaza y
 * ninguno queda vivo sin su servidor. Con un CLI de prueba (casos límite) y con el real (muchas personas y roles a la vez).
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { forgetWarm, runCli, warmLimits, warmPids, warmStats } from "../agent/lib/mcp/server.js";
import { createWarm, type Warm } from "../agent/lib/mcp/warm.js";
import { tempDir } from "./support/tempDir.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (ok: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
  expect(ok()).toBe(true);
};
const kill = (c: ChildProcess) => void c.kill("SIGKILL");

/** Un CLI con estado de módulo, como el real, y con las formas de portarse mal. */
const FAKE = `
let calls = 0; let role;
const currentRole = () => (role ??= process.env.LINKY_ACCESS);
async function main() {
  const cmd = process.argv[2];
  if (cmd === "crash") setImmediate(() => { throw new Error("se cayó"); });
  if (cmd === "crash" || cmd === "hang") return new Promise(() => setInterval(() => undefined, 1000));
  if (cmd === "late") setTimeout(() => console.log("tarde"), 200);
  if (cmd === "exit") process.exitCode = 3;
  globalThis.boot ??= Math.random();
  globalThis.seen = [...(globalThis.seen ?? []), process.env.SECRET];
  console.error("aviso");
  console.log(JSON.stringify({ calls: ++calls, role: currentRole(), secret: process.env.SECRET ?? null, argv: process.argv.slice(2), pid: process.pid, boot: globalThis.boot, seen: globalThis.seen }));
}
exports.done = main();
`;

describe("proceso caliente", { timeout: 60_000 }, () => {
  const open: Warm[] = [];
  afterEach(() => open.splice(0).forEach((w) => w.close(kill)));
  async function setup(opts: Partial<Parameters<typeof createWarm>[0]> = {}) {
    const entry = path.join(await tempDir("linky-caliente-"), "cli.cjs");
    await writeFile(entry, FAKE);
    const warm = createWarm({ kill, max: 4, spares: 1, ...opts });
    open.push(warm);
    const shared = { ...process.env };
    const run = (owner: string, args: string[] = [], env: Record<string, string> = {}, o: { timeoutMs?: number; signal?: AbortSignal } = {}) =>
      warm.run(entry, args, { ...shared, ...env }, { owner, timeoutMs: o.timeoutMs ?? 20_000, signal: o.signal, shared });
    const json = async (...a: Parameters<typeof run>) => JSON.parse((await run(...a))!.stdout) as { calls: number; role?: string; secret: string | null; argv: string[]; pid: number; boot: number; seen: unknown[] };
    return { warm, run, json };
  }

  it("la misma persona reutiliza su proceso y cada llamada empieza sin nada de la anterior", async () => {
    const { json, run } = await setup();
    const a = await json("ana", ["uno"], { LINKY_ACCESS: "lider", SECRET: "clave" });
    expect(a).toMatchObject({ calls: 1, role: "lider", secret: "clave", argv: ["uno"] });
    expect(await json("ana", ["dos"], { LINKY_ACCESS: "usuario" })).toMatchObject({ calls: 1, role: "usuario", secret: null, argv: ["dos"], pid: a.pid });
    expect(await run("ana", ["exit"])).toMatchObject({ code: 3, stderr: "aviso\n", timedOut: false });
    expect(await run("ana", ["dos"])).toMatchObject({ code: 0 });
  });

  it("un proceso nunca pasa de una persona a otra, ni con el cupo lleno", async () => {
    const { json, warm } = await setup({ max: 2, spares: 1 });
    const of = new Map<number, string>();
    for (let round = 0; round < 4; round++) {
      for (const who of ["ana", "luis", "sara"]) {
        const r = await json(who, [], { SECRET: who });
        expect(of.get(r.boot) ?? who).toBe(who);
        of.set(r.boot, who);
        expect(new Set(r.seen)).toEqual(new Set([who])); // ni siquiera lo global del proceso es de otra persona
        expect(warm.pids().length).toBeLessThanOrEqual(2);
      }
    }
  });

  it("el propio proceso se niega a atender a otra persona, aunque se lo pidan", async () => {
    const entry = path.join(await tempDir("linky-caliente-"), "cli.cjs");
    await writeFile(entry, FAKE);
    const child = spawn(process.execPath, [path.join(ROOT, "agent", "lib", "mcp", "warmHost.ts"), entry], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
    const replies: Array<{ type: string; id?: number }> = [];
    child.on("message", (m) => replies.push(m as { type: string; id?: number }));
    const ask = async (id: number, owner: string) => {
      child.send({ type: "run", id, owner, args: [], env: {}, timeoutMs: 10_000 });
      await until(() => replies.some((r) => r.id === id && r.type !== "started"));
      return replies.filter((r) => r.id === id).pop()!.type;
    };
    expect([await ask(1, "ana"), await ask(2, "luis"), await ask(3, "ana")]).toEqual(["done", "refused", "done"]);
    child.disconnect();
    await until(() => child.exitCode !== null);
  });

  it("si se cae, se cuelga o se cancela, la llamada lo dice y la siguiente sale bien con otro proceso", async () => {
    const { json, run } = await setup();
    const first = await json("ana");
    expect(await run("ana", ["crash"])).toMatchObject({ code: expect.any(Number), stderr: expect.stringContaining("se cayó"), timedOut: false });
    expect(await run("ana", ["hang"], {}, { timeoutMs: 400 })).toMatchObject({ code: null, timedOut: true });
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 300);
    expect(await run("ana", ["hang"], {}, { signal: stop.signal })).toMatchObject({ timedOut: false, stdout: "" });
    const last = await json("ana");
    expect(last.pid).not.toBe(first.pid);
    expect(alive(first.pid)).toBe(false);
  });

  it("lo que una llamada deja abierto termina antes de responder y ese proceso no se usa más", async () => {
    const { json, run } = await setup();
    const r = (await run("ana", ["late"]))!;
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/tarde/);
    expect((await json("ana")).pid).not.toBe(JSON.parse(r.stdout.split("\n")[0]).pid);
  });

  it("uno en espera que muere por fuera se reemplaza, los ociosos se cierran solos y al cerrar no queda ninguno", async () => {
    const { json, warm } = await setup({ idleMs: 700 });
    const a = await json("ana");
    process.kill(a.pid, "SIGKILL");
    await until(() => !alive(a.pid));
    const b = await json("ana");
    expect(b.pid).not.toBe(a.pid);
    await until(() => !alive(b.pid));
    await json("luis");
    const pids = warm.pids().map((p) => p.pid);
    expect(pids.length).toBeGreaterThan(0);
    warm.close(kill);
    await until(() => pids.every((p) => !alive(p)));
  });
});

describe("el CLI real en procesos calientes", () => {
  const ROLES = [
    { role: "usuario", team: [] },
    { role: "lider", teamTag: "LIDER DEMO", team: ["persona@ejemplo.com"] },
    { role: "admin", team: [] },
  ];

  it.each([
    ["sin lugar para todas", 6],
    ["con lugar para todas", 48],
  ])("muchas personas a la vez, con roles distintos (%s): cada una recibe lo mismo que con un proceso nuevo solo para ella", async (_, max) => {
    warmLimits({ max, spares: 2 });
    const people = await Promise.all(
      Array.from({ length: 15 }, async (_, i) => ({
        id: `persona-${i}`,
        role: ROLES[i % 3].role,
        dir: await tempDir("linky-persona-"),
        env: { LINKY_SECRET_BACKEND: "vault", LINKY_VAULT_KEY: randomBytes(32).toString("base64"), LINKY_AZURE_MODE: "mock", LINKY_RIPOR_MODE: "mock", LINKY_ACCESS: JSON.stringify(ROLES[i % 3]) },
      })),
    );
    const hu = (id: string) => ["azure", "manage", "preview", `--actions=${JSON.stringify([{ accion: "crear_hu", sprint: "Sprint 12", titulo: `HU de ${id}`, descripcion: `Trabajo de ${id}` }])}`];
    // Por su número de orden, no por el pid: Windows vuelve a usar el pid de un proceso que ya se cerró.
    const owners = new Map<number, string>();
    const mixed: string[] = [];
    const seen = setInterval(() => {
      for (const { serial, owner } of warmPids()) {
        if (!owner) continue;
        const was = owners.get(serial) ?? owner;
        owners.set(serial, was);
        if (was !== owner) mixed.push(`${serial}: ${was} → ${owner}`);
      }
    }, 5);
    const before = warmStats();
    try {
      await Promise.all(
        people.map(async (p) => {
          const env = { ...p.env, LINKY_DATA_DIR: p.dir };
          // Dos llamadas suyas a la vez, y luego otra ronda: el rol, la carpeta y la bóveda siguen siendo los suyos.
          for (let round = 0; round < 2; round++) {
            const cookie = `cookie: sesion-${p.id}-${round}`;
            const [preview, find] = await Promise.all([runCli(hu(p.id), 60_000, { env, owner: p.id }), runCli(["azure", "find", "--limit=50"], 60_000, { env, owner: p.id })]);
            const saved = JSON.parse(await readFile(path.join(p.dir, "last-manage-preview.json"), "utf8").catch(() => "null"));
            if (p.role === "usuario") expect(preview.stdout).toMatch(/líder/);
            else {
              expect(JSON.parse(preview.stdout).mostrarAlUsuario.join("\n")).toContain(`HU de ${p.id}`);
              expect(JSON.stringify(saved)).toContain(`HU de ${p.id}`);
            }
            expect(find.code).toBe(0);
            await runCli(["ripor", "login", "--paste"], 60_000, { env: { ...env, LINKY_RIPOR_SESSION_INPUT: cookie }, owner: p.id });
          }
          const alone = await runCli(hu(p.id), 60_000, { env });
          const warm = await runCli(hu(p.id), 60_000, { env, owner: p.id });
          const clean = (s: string) => s.replace(/[0-9a-f]{64}/g, "").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "");
          expect([warm.code, clean(warm.stdout)]).toEqual([alone.code, clean(alone.stdout)]);
        }),
      );
    } finally {
      clearInterval(seen);
    }
    expect(mixed).toEqual([]);
    expect(owners.size).toBeGreaterThan(1);
    if (max > 2 * people.length) expect(warmStats().reused - before.reused).toBeGreaterThanOrEqual(people.length);
    for (const p of people) forgetWarm(p.id);
  }, 240_000);

  it("si el admin cambia el rol, rige desde la siguiente llamada aunque el proceso sea el mismo", async () => {
    const env = { LINKY_DATA_DIR: await tempDir("linky-rol-"), LINKY_SECRET_BACKEND: "vault", LINKY_VAULT_KEY: randomBytes(32).toString("base64"), LINKY_AZURE_MODE: "mock" };
    const hu = (role: number) => runCli(["azure", "manage", "preview", `--actions=${JSON.stringify([{ accion: "crear_hu", sprint: "Sprint 12", titulo: "Tablero de control", descripcion: "Tablero" }])}`], 60_000, { env: { ...env, LINKY_ACCESS: JSON.stringify(ROLES[role]) }, owner: "cambia" });
    expect((await hu(1)).stdout).toContain("Tablero de control");
    const [pid] = warmPids().filter((p) => p.owner === "cambia");
    const after = await hu(0);
    expect(after.code).toBe(1);
    expect(after.stdout).toMatch(/líder/);
    expect(warmPids().filter((p) => p.owner === "cambia")).toEqual([pid]);
  }, 90_000);

  it("si el servidor se cae de golpe, sus procesos se cierran solos", async () => {
    const script = path.join(await tempDir("linky-caida-"), "servidor.ts");
    const server = pathToFileURL(path.join(ROOT, "agent", "lib", "mcp", "server.ts")).href;
    await writeFile(
      script,
      `import { runCli, warmPids, warmUp } from ${JSON.stringify(server)};
       (async () => { await warmUp(); await runCli(["chat", "status"], 60000, { owner: "ana" }); await new Promise((r) => setTimeout(r, 600));
       process.stdout.write(JSON.stringify(warmPids().map((p) => p.pid)) + "\\n"); setInterval(() => undefined, 1000); })();`,
    );
    const srv = spawn(process.execPath, ["--import", pathToFileURL(path.join(ROOT, "node_modules", "tsx", "dist", "loader.mjs")).href, script], { cwd: ROOT, stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, LINKY_DATA_DIR: await tempDir("linky-caida-datos-") } });
    const pids = await new Promise<number[]>((r) => srv.stdout!.once("data", (d) => r(JSON.parse(String(d)))));
    expect(pids.length).toBe(2); // el suyo y el de repuesto
    expect(pids.every(alive)).toBe(true);
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(srv.pid), "/F"], { stdio: "ignore" });
    else srv.kill("SIGKILL");
    await until(() => pids.every((p) => !alive(p)));
  }, 90_000);
});
