/**
 * Carpeta temporal de cada corrida de pruebas (núcleo y web). El `globalSetup` de vitest la crea y apunta
 * TMPDIR, TEMP y TMP a ella antes de lanzar los workers: lo que crean las pruebas, el código bajo prueba y los
 * procesos del CLI que lanzan queda adentro, y se borra al terminar la corrida. La auditoría de secretos de las
 * pruebas también va ahí (nunca a ~/.linky).
 *
 * Si una corrida murió sin limpiar (proceso cerrado a la fuerza), su carpeta se borra al empezar la siguiente:
 * el nombre lleva el pid de vitest y solo se borran las de procesos que ya no existen.
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const PREFIX = "linky-test-run-";
const ENV_KEYS = ["TMPDIR", "TEMP", "TMP", "LINKY_SECRET_AUDIT_FILE"] as const;
const RM_OPTS = { recursive: true, force: true, maxRetries: 10, retryDelay: 200 } as const;

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: existe pero es de otro usuario.
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function removeStaleRuns(base: string): void {
  for (const name of readdirSync(base)) {
    if (!name.startsWith(PREFIX)) continue;
    const pid = Number(name.slice(PREFIX.length).split("-")[0]);
    if (!Number.isInteger(pid) || pid <= 0 || processAlive(pid)) continue;
    try {
      rmSync(path.join(base, name), RM_OPTS);
    } catch (e) {
      process.stderr.write(`No se pudo borrar ${path.join(base, name)}: ${(e as Error).message}\n`);
    }
  }
}

/** Crea la carpeta de la corrida y devuelve la limpieza para el teardown del `globalSetup`. */
export function createTestTempRoot(): { root: string; teardown: () => void } {
  const base = tmpdir();
  removeStaleRuns(base);
  const root = mkdtempSync(path.join(base, `${PREFIX}${process.pid}-`));
  const previous = new Map(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ["TMPDIR", "TEMP", "TMP"] as const) process.env[k] = root;
  process.env.LINKY_SECRET_AUDIT_FILE = path.join(root, "secret-access.jsonl");
  return {
    root,
    teardown() {
      for (const [k, v] of previous) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      try {
        rmSync(root, RM_OPTS);
      } catch (e) {
        // Un archivo todavía abierto: la siguiente corrida la borra (el pid ya no existirá).
        process.stderr.write(`No se pudo borrar la carpeta temporal de las pruebas ${root}: ${(e as Error).message}\n`);
      }
    },
  };
}
