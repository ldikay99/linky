import { mkdir, open, rm, stat } from "node:fs/promises";
import path from "node:path";

/**
 * Candado entre procesos para leer, cambiar y guardar un archivo: varios comandos de la misma persona corren a la vez, y sin
 * él el último en guardar borraría lo del otro. `staleMs`: desde cuándo un candado es de un proceso muerto (más que lo que puede
 * tardar `fn`).
 */
export async function withLock<T>(file: string, fn: () => Promise<T>, staleMs = 3_000): Promise<T> {
  const lock = `${file}.lock`;
  // Primera escritura de la persona: sin la carpeta, el candado nunca se podría crear.
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  for (;;) {
    try {
      await (await open(lock, "wx")).close();
      break;
    } catch (e) {
      // Ocupado por otro proceso (en Windows, también mientras otro lo borra); cualquier otro error no se arregla esperando.
      if (!["EEXIST", "EPERM", "EBUSY"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
      const age = await stat(lock).then((s) => Date.now() - s.mtimeMs, () => 0);
      if (age > staleMs) await rm(lock, { force: true }).catch(() => undefined); // candado abandonado (proceso muerto)
      await new Promise((r) => setTimeout(r, 30));
    }
  }
  try {
    return await fn();
  } finally {
    await rm(lock, { force: true });
  }
}
