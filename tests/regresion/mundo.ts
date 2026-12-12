/**
 * Montaje de la suite de regresión de punta a punta (CLI y MCP reales, servidores simulados).
 *
 * Una persona con su propio directorio de datos y su bóveda cifrada, Azure DevOps y Ripor simulados
 * (web/tests/e2e/fakes.ts) y, si se pide, su calendario iCal. El CLI y el servidor MCP corren como procesos reales y
 * llegan a los simulados con net-guard.mjs, que bloquea cualquier otro destino y el navegador de Linky: nunca se toca
 * Azure, Ripor ni Google reales, y no hace falta ningún PAT.
 */
import { randomBytes } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect } from "vitest";
import { runCli } from "../../agent/lib/mcp/server.js";
import { guardarPerfil } from "./perfil.js";
import { saveRiporProfile } from "../../agent/lib/ripor/profileStore.js";
import { buildRiporProfileFromSetup } from "../../agent/lib/ripor/setup.js";
import {
  ME,
  ORG,
  PROJECT,
  RIPOR_AREA,
  RIPOR_AUTH_COOKIE,
  RIPOR_TASK,
  RIPOR_TRANSPORT,
  riporCookieValue,
  startFakeAzure,
  startFakeCalendar,
  startFakeRipor,
  type FakeAzure,
  type FakeCalendar,
  type FakeRipor,
} from "../../web/tests/e2e/fakes.js";

export { ME, ORG, PROJECT, RIPOR_AREA };

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const GUARD = pathToFileURL(path.join(ROOT, "web", "tests", "e2e", "net-guard.mjs")).href;
const TSX = path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const SERVER = path.join(ROOT, "agent", "lib", "mcp", "server.ts");
const CLI_TIMEOUT = 120_000;

/** Sprint pasado y fijo de las pruebas (el 16 de noviembre es festivo de Colombia). */
export const SPRINT = { name: "Sprint 11", start: "2026-11-16", finish: "2026-11-27" };

export type Salida = { ok: boolean; code: number | null; json: any; text: string };

export type McpCliente = {
  /** Llama una herramienta MCP; devuelve lo mismo que el CLI (la herramienta ejecuta el CLI). */
  tool(name: string, args?: Record<string, unknown>): Promise<Salida>;
  tools(): Promise<string[]>;
  close(): Promise<void>;
};

export type Mundo = {
  day: string;
  dir: string;
  linkyDir: string;
  azure: FakeAzure;
  ripor: FakeRipor;
  calendar?: FakeCalendar;
  pat: string;
  cookie: string;
  /** Una llamada al CLI de Linky (proceso real). */
  cli(...args: string[]): Promise<Salida>;
  /** Cliente del servidor MCP de Linky (proceso real, mismo directorio de datos). */
  mcp(): Promise<McpCliente>;
  /** Peticiones que intentaron salir a otro destino que los simulados (el navegador no cuenta). */
  redExterna(): Array<{ kind: string; target: string }>;
  close(): Promise<void>;
};

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** ICS de un día con las reuniones indicadas (hora de Bogotá, una por hora desde las 9). */
export function icsDelDia(day: string, titulos: string[]): string {
  const ymd = day.replaceAll("-", "");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    ...titulos.flatMap((t, i) => [
      "BEGIN:VEVENT",
      `UID:reg-${i}-${ymd}`,
      `SUMMARY:${t}`,
      `DTSTART;TZID=America/Bogota:${ymd}T${String(9 + i).padStart(2, "0")}0000`,
      `DTEND;TZID=America/Bogota:${ymd}T${String(10 + i).padStart(2, "0")}0000`,
      "END:VEVENT",
    ]),
    "END:VCALENDAR",
  ].join("\r\n");
}

export type Opciones = {
  /** Día del registro (YYYY-MM-DD) y el anterior (la Task de ayer no cuenta hoy). */
  day: string;
  previousDay: string;
  /** Eventos del calendario de ese día: la persona conecta su dirección iCal. */
  reuniones?: string[];
};

export async function crearMundo(opts: Opciones): Promise<Mundo> {
  const cierres: Array<() => Promise<void>> = [];
  const close = async () => {
    for (const f of cierres.splice(0).reverse()) await f().catch(() => undefined);
  };
  try {
    const pat = `reg${randomBytes(36).toString("base64url")}`;
    const cookie = riporCookieValue(randomBytes(8).toString("hex"));
    const azure = await startFakeAzure({ day: opts.day, previousDay: opts.previousDay, pat, sprints: [SPRINT] });
    cierres.push(() => azure.close());
    const ripor = await startFakeRipor({ cookie });
    cierres.push(() => ripor.close());
    let calendar: FakeCalendar | undefined;
    if (opts.reuniones) {
      const key = randomBytes(16).toString("hex");
      calendar = await startFakeCalendar({ key, calendarId: ME.mail, ics: icsDelDia(opts.day, opts.reuniones) });
      cierres.push(() => calendar!.close());
    }
    const dir = await mkdtemp(path.join(tmpdir(), "linky-regresion-"));
    cierres.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
    const linkyDir = path.join(dir, "linky");
    await mkdir(linkyDir, { recursive: true });
    const netLog = path.join(dir, "red.jsonl");
    const map: Record<string, string> = { "https://dev.azure.com": azure.url, "https://ripor.co": ripor.url };
    if (calendar) map["https://calendar.google.com"] = calendar.url;
    const env: Record<string, string> = {
      LINKY_DATA_DIR: linkyDir,
      LINKY_SECRET_BACKEND: "vault",
      LINKY_VAULT_KEY: randomBytes(32).toString("base64"),
      LINKY_SECRET_AUDIT_FILE: path.join(dir, "secretos.jsonl"),
      LINKY_TEST_NET_MAP: JSON.stringify(map),
      LINKY_TEST_NET_LOG: netLog,
      NODE_OPTIONS: `--import=${GUARD}`,
    };

    const cli = async (...args: string[]): Promise<Salida> => {
      const r = await runCli(args, CLI_TIMEOUT, { env });
      if (r.timedOut) throw new Error(`Tiempo agotado: linky ${args.join(" ")}`);
      const text = r.stdout.trim() || r.stderr.trim();
      return { ok: r.code === 0, code: r.code, json: parse(r.stdout), text };
    };

    // La persona conecta Azure con su PAT (entrada de un solo uso) y Ripor con su sesión, como en el onboarding.
    const conectar = await runCli(["azure", "connect", "--org", ORG, "--primary"], CLI_TIMEOUT, { env: { ...env, LINKY_AZURE_PAT_INPUT: pat } });
    expect(conectar.code, conectar.stdout + conectar.stderr).toBe(0);
    const login = await runCli(["ripor", "login", "--paste"], CLI_TIMEOUT, { env: { ...env, LINKY_RIPOR_SESSION_INPUT: `cookie: _ga=GA1.1; ${RIPOR_AUTH_COOKIE}=${cookie}` } });
    expect(login.code, login.stdout + login.stderr).toBe(0);
    const setup = buildRiporProfileFromSetup({
      uiObserved: true,
      uiAreaProjects: [{ ...RIPOR_AREA, verifiedFromUi: true }],
      chosenAreaProjectLabel: RIPOR_AREA.label,
      uiTaskOptions: [{ label: RIPOR_TASK.label, uiValue: String(RIPOR_TASK.id), verifiedFromUi: true }],
      chosenTaskLabel: RIPOR_TASK.label,
      uiTransportOptions: [{ ...RIPOR_TRANSPORT, verifiedFromUi: true }],
      chosenTransportLabel: RIPOR_TRANSPORT.label,
    });
    expect(setup.errors).toEqual([]);
    await saveRiporProfile(setup.profile!, linkyDir);
    await guardarPerfil(linkyDir);
    if (calendar) {
      const c = await runCli(["calendar", "connect"], CLI_TIMEOUT, { env: { ...env, LINKY_CALENDAR_ICAL_INPUT: calendar.address } });
      expect(c.code, c.stdout + c.stderr).toBe(0);
    }
    // Lo que pasó al conectar no cuenta como registro del día.
    azure.hits.length = 0;
    ripor.hits.length = 0;

    return {
      day: opts.day,
      dir,
      linkyDir,
      azure,
      ripor,
      calendar,
      pat,
      cookie,
      cli,
      async mcp() {
        const c = await abrirMcp(env);
        cierres.push(() => c.close());
        return c;
      },
      redExterna: () =>
        (existsSync(netLog) ? readFileSync(netLog, "utf8").trim().split("\n").filter(Boolean) : []).map((l) => JSON.parse(l) as { kind: string; target: string }).filter((b) => b.kind !== "browser"),
      close,
    };
  } catch (e) {
    await close();
    throw e;
  }
}

/** Servidor MCP por stdio (JSON-RPC por líneas) con el mismo entorno que el CLI; se cierra con el cliente. */
async function abrirMcp(env: Record<string, string>): Promise<McpCliente> {
  const srv: ChildProcess = spawn(process.execPath, [TSX, SERVER], { cwd: ROOT, env: { ...process.env, ...env, NO_COLOR: "1" }, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  const rl = createInterface({ input: srv.stdout! });
  const esperando = new Map<number, (m: any) => void>();
  rl.on("line", (l) => {
    const m = parse(l) as { id?: number } | null;
    if (m?.id !== undefined) esperando.get(m.id)?.(m);
  });
  let n = 0;
  const llamar = (method: string, params?: unknown) =>
    new Promise<any>((resolve, reject) => {
      const id = ++n;
      const timer = setTimeout(() => reject(new Error(`MCP sin respuesta: ${method}`)), CLI_TIMEOUT);
      esperando.set(id, (m) => {
        clearTimeout(timer);
        resolve(m);
      });
      srv.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  await llamar("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "regresion", version: "1" } });
  srv.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  return {
    async tool(name, args = {}) {
      const m = await llamar("tools/call", { name, arguments: args });
      const text: string = m.result?.content?.[0]?.text ?? m.error?.message ?? "";
      return { ok: m.result?.isError !== true && !m.error, code: m.result?.isError ? 1 : 0, json: parse(text), text };
    },
    async tools() {
      return ((await llamar("tools/list")).result.tools as Array<{ name: string }>).map((t) => t.name);
    },
    async close() {
      rl.close();
      srv.stdin!.end();
      await new Promise<void>((r) => {
        if (srv.exitCode !== null) return r();
        const t = setTimeout(() => {
          srv.kill();
          r();
        }, 5000);
        srv.once("exit", () => {
          clearTimeout(t);
          r();
        });
      });
    },
  };
}

/** Horas por día del informe `report hours` (null si el día no aparece). */
export function dia(informe: any, fecha: string): { estado: string; esperado: number; azure: number; ripor: number; diferencia: number } {
  const d = (informe.dias as any[]).find((x) => x.fecha === fecha);
  if (!d) throw new Error(`El informe no trae el ${fecha}`);
  return d;
}

function archivos(dir: string): string[] {
  return existsSync(dir)
    ? readdirSync(dir).flatMap((n) => {
        const p = path.join(dir, n);
        return statSync(p).isDirectory() ? archivos(p) : [p];
      })
    : [];
}

/** El PAT y la sesión de Ripor no quedan en claro en ningún archivo de la persona, y nada salió hacia otro destino. */
export function expectSinFugas(w: Mundo) {
  const files = archivos(w.dir);
  expect(files.length).toBeGreaterThan(3);
  for (const f of files) {
    const bytes = readFileSync(f);
    expect(bytes.includes(w.pat), f).toBe(false);
    expect(bytes.includes(w.cookie), f).toBe(false);
  }
  expect(w.redExterna(), "peticiones fuera de los simulados").toEqual([]);
}
