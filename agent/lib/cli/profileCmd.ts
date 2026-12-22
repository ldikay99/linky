/**
 * `linky profile`: el perfil de la persona, que Linky arma solo desde Azure (ver profile/auto.ts).
 *   (sin opción)     lo muestra; si no hay, lo arma en ese momento
 *   --deduce         vuelve a leer Azure, completa lo que falte y dice qué proyectos y etiquetas hay para elegir
 *   --set '<json>'   corrige a mano (también un archivo JSON): eso Linky ya no lo cambia. `creaHu`, solo en una terminal
 */
import { completeProfile, ensureProfile, pendingProfile, profileView, setProfile, type ProfilePatch } from "../profile/auto.js";
import { loadProfile } from "../profile/store.js";
import { errorLine } from "../security/redact.js";
import { parseJsonText, readJsonFile } from "../storage/jsonFile.js";
import type { Argv } from "./args.js";
import { LinkyError, printJson } from "./output.js";

export async function runProfile(a: Argv, dataDir?: string): Promise<void> {
  const mock = a.has("--mock");
  if (a.has("--set")) {
    const raw = a.arg("--set")?.trim();
    if (!raw) throw new LinkyError("profile --set lleva un objeto JSON o la ruta de un archivo.", `npm run linky -- profile --set '{"proyecto":"<nombre>"}'`);
    const patch = raw.startsWith("{") ? parseJsonText<ProfilePatch>(raw, "--set") : await readJsonFile<ProfilePatch>(raw);
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new LinkyError("profile --set lleva un objeto JSON.");
    printJson({ ok: true, perfil: profileView(await setProfile(patch, dataDir, { mock, terminal: Boolean(process.stdin.isTTY && process.stdout.isTTY) })) });
    return;
  }
  if (a.has("--deduce")) {
    try {
      const r = await completeProfile(dataDir, { force: true, options: true, mock });
      printJson({ perfil: profileView(r.profile), completado: r.filled, opciones: r.azure && { proyectos: r.azure.proyectos, etiquetas: r.azure.etiquetas, hus: r.azure.hus } });
    } catch (e) {
      // Azure no contestó: lo que ya hay sigue sirviendo.
      const saved = await loadProfile(dataDir);
      if (!saved?.azure.project) throw e;
      printJson({ perfil: profileView(saved), completado: [], aviso: errorLine(e, 200) });
    }
    return;
  }
  const profile = await ensureProfile(dataDir, { mock }).catch(async (e) => {
    const pending = await pendingProfile(dataDir);
    if (!pending) throw e;
    return pending;
  });
  printJson({ perfil: profileView(profile) });
}
