/** Auditoría de accesos a secretos en este equipo (solo lectura): qué proceso, qué secreto, acción y resultado; nunca el valor. */
import { localSecretAuditFile, readSecretAuditFile } from "../security/secretAudit.js";
import type { argvHelpers } from "./riporHttp.js";

type Argv = ReturnType<typeof argvHelpers>;

export async function runSecretsCommand(sub: string | undefined, a: Argv, dataDir?: string): Promise<void> {
  if (sub === "audit") {
    const limit = Math.max(1, Math.min(1000, Number(a.arg("--limit") ?? 50) || 50));
    const file = localSecretAuditFile(dataDir);
    const entries = (await readSecretAuditFile(file)).slice(-limit).reverse();
    console.log(
      JSON.stringify({ archivo: file, total: entries.length, accesos: entries.map((e) => ({ ...e, at: new Date(e.at).toISOString() })) }, null, 2),
    );
    return;
  }
  console.log(`linky secrets <audit>
  audit [--limit N]   últimos accesos a secretos (proceso, secreto por nombre, acción, resultado); nunca el valor`);
  if (sub) process.exitCode = 1;
}
