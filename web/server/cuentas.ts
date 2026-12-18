/**
 * Herramienta de cuentas para quien instala u opera Linky: crea las primeras cuentas (owner y admin) y resuelve accesos sin entrar a la
 * web. Usa la misma configuración (variables de entorno) y la misma base que el servidor.
 * Sin enlaces: genera una contraseña inicial al azar, la muestra una sola vez y la persona la cambia al entrar.
 *
 *   npm run web:cuentas -- owner --correo persona@empresa.com --nombre "Nombre Apellido"   (quien instaló Linky; única)
 *   npm run web:cuentas -- admin --correo persona@empresa.com --nombre "Nombre Apellido"
 *   npm run web:cuentas -- clave --correo persona@empresa.com       (olvidó la contraseña: una inicial nueva)
 *   npm run web:cuentas -- desbloquear --correo persona@empresa.com
 *   npm run web:cuentas -- lista
 */
import { parseArgs } from "node:util";
import { loadConfig } from "./config.js";
import { accountHash, initialPassword } from "./security/accounts.js";
import { KeyRing, resolveMasterKey } from "./security/crypto.js";
import { PASSWORD_PARAMS, hashPassword, type Argon2Params } from "./security/password.js";
import { attachSecretAccessLog, startSecretAccessLog, stopSecretAccessLog } from "./security/secretAccess.js";
import { openStore, type Store } from "./store/db.js";
import { Schemas } from "../shared/schemas.js";

const USO = `Uso: npm run web:cuentas -- <admin|clave|desbloquear|owner|lista> [--correo <correo>] [--nombre <nombre>]`;

export type CuentasResult = { ok: boolean; lines: string[] };

/** Lógica de la herramienta, separada de la entrada y salida para probarla. */
export async function runCuentas(argv: string[], deps: { config: ReturnType<typeof loadConfig>; store: Store; passwordParams?: Argon2Params }): Promise<CuentasResult> {
  const { config, store } = deps;
  const { positionals, values } = parseArgs({ args: argv, allowPositionals: true, options: { correo: { type: "string" }, nombre: { type: "string" } } });
  const cmd = positionals[0];
  const fail = (...lines: string[]): CuentasResult => ({ ok: false, lines });
  const emailOk = values.correo ? Schemas.newUser.shape.email.safeParse(values.correo) : null;
  const email = emailOk?.success ? emailOk.data : null;
  const multiNote = config.tenancy === "multi" ? [] : ["Esta instalación está en modo single: el inicio de sesión con contraseña aplica con LINKY_WEB_TENANCY=multi."];
  /** Contraseña inicial: se guarda solo su hash, se muestra una vez y la persona la cambia al entrar. */
  const issue = async (userId: string) => {
    const password = initialPassword();
    await store.setPassword(userId, await hashPassword(password, deps.passwordParams ?? PASSWORD_PARAMS));
    await store.updateUser(userId, { mustChangePassword: true });
    await store.deleteSessions(userId);
    await store.forgetDevices(userId);
    return [
      `Contraseña inicial (se muestra solo esta vez): ${password}`,
      "Entrégala solo a esa persona. Entra con su correo y esta contraseña, y Linky le pide cambiarla.",
      ...multiNote,
    ];
  };

  if (cmd === "lista") {
    const users = await store.listUsers();
    if (!users.length) return { ok: true, lines: ["No hay cuentas."] };
    return { ok: true, lines: users.map((u) => `${u.role.padEnd(7)} ${u.disabledAt ? "desactivada" : "activa     "} ${u.email ?? "(sin correo)"} ${u.name}`) };
  }
  if (!["admin", "clave", "desbloquear", "owner"].includes(cmd ?? "")) return fail(USO);
  if (!email) return fail("Falta --correo con un correo válido.", USO);

  if (cmd === "admin") {
    const name = values.nombre?.trim() ?? "";
    if (!name || name.length > 200) return fail("Falta --nombre (hasta 200 caracteres).", USO);
    if (await store.userByEmail(email)) return fail("Ya hay una cuenta con ese correo. Para una contraseña nueva usa: clave --correo …");
    const u = await store.createUser(name, email, "admin");
    const lines = await issue(u.id);
    await store.audit(null, "cuentas.admin.created", `persona ${u.id}`);
    return { ok: true, lines: [`Cuenta admin creada para ${email}.`, ...lines] };
  }

  if (cmd === "owner") {
    const name = values.nombre?.trim() ?? "";
    const before = await store.owner();
    const other = await store.userByEmail(email);
    if (other && other.id !== before?.id) return fail("Ese correo ya es de otra cuenta.");
    if (!before && (!name || name.length > 200)) return fail("Falta --nombre (hasta 200 caracteres).", USO);
    const owner = before ?? (await store.createUser(name, email, "owner"));
    if (before && name) await store.updateUser(owner.id, { name });
    await store.updateUser(owner.id, { email, disabledAt: null });
    const lines = await issue(owner.id);
    await store.audit(null, "cuentas.owner.email", `persona ${owner.id}`);
    return { ok: true, lines: [`La cuenta owner queda con el correo ${email}.`, ...lines] };
  }

  const u = await store.userByEmail(email);
  if (!u) return fail("No hay una cuenta con ese correo.");
  await store.clearAccountThrottle(accountHash(email));
  if (cmd === "desbloquear") {
    await store.audit(null, "cuentas.unlocked", `persona ${u.id}`);
    return { ok: true, lines: [`${email} queda desbloqueada.`] };
  }
  if (u.disabledAt) return fail("La cuenta está desactivada. Un admin la reactiva en Personas.");
  const lines = await issue(u.id);
  await store.audit(null, "cuentas.password", `persona ${u.id}`);
  return { ok: true, lines: [`Contraseña nueva para ${email} (también queda desbloqueada y se cerraron sus sesiones).`, ...lines] };
}

async function main() {
  // Accesos a secretos de esta herramienta (clave maestra): a la auditoría de la web.
  startSecretAccessLog();
  const config = loadConfig();
  const master = await resolveMasterKey(config.masterKey, config.masterKeySource);
  const store = await openStore(config.dataDir, new KeyRing(master.key), config.database, master);
  try {
    await attachSecretAccessLog(store);
    const r = await runCuentas(process.argv.slice(2), { config, store });
    (r.ok ? process.stdout : process.stderr).write(`${r.lines.join("\n")}\n`);
    process.exitCode = r.ok ? 0 : 1;
  } finally {
    await stopSecretAccessLog();
    await store.close();
  }
}

if (process.argv[1] && /cuentas\.(ts|js)$/.test(process.argv[1])) {
  main().catch((e) => {
    process.stderr.write(`No se pudo completar: ${(e as Error).message}\n`);
    process.exit(1);
  });
}
