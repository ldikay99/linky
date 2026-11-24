/**
 * Borrado de carpetas de una persona sin salir nunca de la raíz esperada.
 * - La carpeta debe quedar estrictamente dentro de la raíz, comparando rutas reales (realpath): ni `..`, ni rutas
 *   absolutas, ni la raíz misma.
 * - Si la carpeta es un enlace (symlink o junction de Windows), se quita el enlace y nunca lo que apunta.
 * - Dentro de la carpeta, fs.rm no sigue enlaces: un enlace a otra carpeta se quita sin tocar su destino.
 */
import { lstat, realpath, rm, unlink } from "node:fs/promises";
import path from "node:path";

const isMissing = (e: unknown) => (e as { code?: string }).code === "ENOENT";

/** true si `child` está estrictamente dentro de `parent` (rutas ya resueltas). */
export function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Borra `target` (carpeta o archivo) si está dentro de `root`. Devuelve false si no existía.
 * Lanza un error si la ruta sale de la raíz: eso nunca se borra.
 */
export async function removeInside(root: string, target: string): Promise<boolean> {
  const base = path.resolve(root);
  const full = path.resolve(base, target);
  if (!isInside(base, full)) throw new Error("Ruta fuera de la carpeta de la persona: no se borra.");
  let st;
  try {
    st = await lstat(full);
  } catch (e) {
    if (isMissing(e)) return false;
    throw e;
  }
  // La carpeta de la persona es un enlace: se quita el enlace, no su destino.
  if (st.isSymbolicLink()) {
    await unlink(full).catch(async (e: NodeJS.ErrnoException) => {
      // Junction de Windows: unlink puede no aplicar; rm sin recursive quita el enlace.
      if (e.code === "EPERM" || e.code === "EISDIR") await rm(full, { force: true });
      else throw e;
    });
    return true;
  }
  // Una carpeta intermedia enlazada podría llevar la ruta real fuera de la raíz.
  const [realBase, realTarget] = await Promise.all([realpath(base), realpath(full)]);
  if (!isInside(realBase, realTarget)) throw new Error("Ruta fuera de la carpeta de la persona: no se borra.");
  await rm(realTarget, { recursive: true, force: true, maxRetries: 3 });
  return true;
}
