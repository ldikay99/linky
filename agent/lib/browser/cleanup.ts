/**
 * Limpieza de navegadores huérfanos de Linky (p. ej. tras cerrar la terminal a la fuerza).
 * Solo toca procesos que usan EL PERFIL DE LINKY; nunca el navegador personal de la persona.
 * Windows, macOS y Linux.
 */
import { execFile, execFileSync } from "node:child_process";
import { access, lstat, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { linkyDataDir } from "../security/paths.js";
import { openBrowserCount, sharedBrowserProfileDir } from "./shared.js";

export type OrphanProcess = { pid: number; name: string };

/** El perfil de siempre, el anterior de Google Chat y los de las cuentas de Google adicionales (`google-…`). */
async function profileDirs(dataDir?: string): Promise<string[]> {
  const root = path.join(linkyDataDir(dataDir), "browser-profiles");
  const google = (await readdir(root).catch(() => [] as string[])).filter((n) => n.startsWith("google-"));
  return [sharedBrowserProfileDir(dataDir), ...google.map((n) => path.join(root, n))];
}

async function linkyProfileDirs(dataDir?: string): Promise<string[]> {
  return (await profileDirs(dataDir)).map((d) => d.toLowerCase().replace(/\\/g, "/"));
}

/** Lo que Chrome deja en la carpeta del perfil mientras la usa (`lockfile` en Windows; `Singleton*` en macOS y Linux). */
const LOCKS = ["lockfile", "SingletonLock", "SingletonSocket", "SingletonCookie"];

/**
 * ¿Algún perfil de Linky tiene la marca de un Chrome que lo usa (o que se cerró a la fuerza)? Sin ella no puede haber un
 * navegador de Linky vivo y no hace falta listar los procesos del sistema (en Windows, PowerShell tarda de 1 a 12 s).
 */
export async function profileInUse(dataDir?: string): Promise<boolean> {
  const marks = (await profileDirs(dataDir)).flatMap((d) => LOCKS.map((f) => path.join(d, f)));
  return (await Promise.all(marks.map((m) => lstat(m).then(() => true, () => false)))).some(Boolean);
}

/**
 * Lista procesos (pid, nombre, línea de comando) del sistema. En Windows, PowerShell tarda de 1 a 4 s: se espera sin
 * detener el proceso, así las demás comprobaciones (Azure, Ripor) avanzan mientras tanto.
 */
async function listProcesses(): Promise<Array<{ pid: number; name: string; cmd: string }>> {
  const run = promisify(execFile);
  if (process.platform === "win32") {
    const { stdout: json } = await run(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        // Filtro en origen: solo navegadores con perfil explícito (no se leen procesos ajenos).
        "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe' OR Name='msedge.exe' OR Name='chromium.exe' OR Name='chrome-headless-shell.exe'\" | " +
          "Where-Object { $_.CommandLine -like '*browser-profiles*' } | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress",
      ],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, windowsHide: true },
    );
    // Algunas líneas de comando traen caracteres de control crudos: se limpian antes de parsear.
    const clean = (json || "").replace(/[\u0000-\u001f]/g, " ").trim() || "[]";
    const parsed = JSON.parse(clean) as Array<{ ProcessId: number; Name: string; CommandLine: string }> | { ProcessId: number; Name: string; CommandLine: string };
    return (Array.isArray(parsed) ? parsed : [parsed]).map((p) => ({ pid: p.ProcessId, name: p.Name, cmd: p.CommandLine }));
  }
  const { stdout: out } = await run("ps", ["-axo", "pid=,comm=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return out
    .split("\n")
    .map((l) => /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(l))
    .filter((m): m is RegExpExecArray => Boolean(m))
    .map((m) => ({ pid: Number(m[1]), name: path.basename(m[2]), cmd: m[3] }));
}

/** Procesos de navegador que usan el perfil de Linky (excluye este proceso). */
export async function findOrphanBrowsers(dataDir?: string): Promise<OrphanProcess[]> {
  if (!(await profileInUse(dataDir))) return [];
  const dirs = await linkyProfileDirs(dataDir);
  return (await listProcesses())
    .filter((p) => p.pid !== process.pid)
    .filter((p) => /chrome|msedge|chromium|headless_shell/i.test(p.name))
    .filter((p) => {
      const cmd = p.cmd.toLowerCase().replace(/\\/g, "/");
      return dirs.some((d) => cmd.includes(d));
    })
    .map((p) => ({ pid: p.pid, name: p.name }));
}

function killTree(pid: number): void {
  try {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } else {
      process.kill(pid, "SIGKILL");
    }
  } catch {
    /* ya terminó */
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

export async function cleanupLinkyBrowsers(dataDir?: string): Promise<{ killed: OrphanProcess[]; locksRemoved: string[]; skipped?: string }> {
  if (openBrowserCount() > 0) return { killed: [], locksRemoved: [], skipped: "Este proceso tiene navegadores abiertos." };
  const orphans = await findOrphanBrowsers(dataDir);
  for (const o of orphans) killTree(o.pid);
  // Bloqueos que Chrome deja si se cerró a la fuerza (solo si ya no queda ningún proceso del perfil).
  const locksRemoved: string[] = [];
  if (!(await findOrphanBrowsers(dataDir)).length) {
    for (const profile of await profileDirs(dataDir)) {
      for (const f of ["SingletonLock", "SingletonSocket", "SingletonCookie", "lockfile"]) {
        const p = path.join(profile, f);
        if (await exists(p)) {
          await rm(p, { force: true }).catch(() => undefined);
          locksRemoved.push(f);
        }
      }
    }
  }
  return { killed: orphans, locksRemoved };
}
