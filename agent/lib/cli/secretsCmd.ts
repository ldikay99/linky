/** Auditoría de accesos a secretos en este equipo (solo lectura): qué proceso, qué secreto, acción y resultado; nunca el valor. */
import { localSecretAuditFile, readSecretAuditFile } from "../security/secretAudit.js";
import type { Argv } from "./args.js";
import { printJson } from "./output.js";

export async function runSecretsCommand(sub: string | undefined, a: Argv, dataDir?: string): Promise<void> {
  if (sub === "audit") {
    const limit = Math.max(1, Math.min(1000, Number(a.arg("--limit") ?? 50) || 50));
    const file = localSecretAuditFile(dataDir);
    const entries = (await readSecretAuditFile(file)).slice(-limit).reverse();
    printJson({ archivo: file, total: entries.length, accesos: entries.map((e) => ({ ...e, at: new Date(e.at).toISOString() })) });
    return;
  }
  console.log(`linky secrets <audit>
  audit [--limit N]   últimos accesos a secretos (proceso, secreto por nombre, acción, resultado); nunca el valor`);
  if (sub) process.exitCode = 1;
}
