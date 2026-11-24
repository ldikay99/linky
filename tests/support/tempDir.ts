/**
 * Carpeta temporal para una prueba. Creada dentro de un `it`, se borra al terminar esa prueba; creada en
 * `beforeAll`/`beforeEach` o al nivel del archivo, al terminar el archivo. Todo queda además dentro de la carpeta
 * de la corrida (`tempRoot.ts`), que se borra al final.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, onTestFinished } from "vitest";

const RM_OPTS = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 } as const;
const fileScoped = new Set<string>();

afterAll(async () => {
  await Promise.all([...fileScoped].map((dir) => rm(dir, RM_OPTS)));
  fileScoped.clear();
});

export async function tempDir(prefix = "linky-test-"): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  try {
    onTestFinished(() => rm(dir, RM_OPTS));
  } catch {
    // Fuera de un `it` no hay prueba en curso: se borra al terminar el archivo.
    fileScoped.add(dir);
  }
  return dir;
}
