/**
 * Herramienta de cuentas para quien opera el servidor: crea la primera cuenta admin y resuelve accesos sin entrar a la
 * web. Usa la misma configuración (variables de entorno) y la misma base que el servidor.
 * Nunca recibe ni muestra contraseñas: entrega un enlace de un solo uso para que la persona fije la suya.
 *
 *   npm run web:cuentas -- admin --correo persona@empresa.com --nombre "Nombre Apellido"
 *   npm run web:cuentas -- enlace --correo persona@empresa.com      (olvidó la contraseña o no activó la cuenta)
 *   npm run web:cuentas -- desbloquear --correo persona@empresa.com
 *   npm run web:cuentas -- duena --correo persona@empresa.com       (la dueña del modo single entra en modo multi)
 *   npm run web:cuentas -- lista
 */
import { parseArgs } from "node:util";
import { loadConfig } from "./config.js";
import { accountKey, issueLink, normalizeEmail } from "./security/accounts.js";
import { KeyRing, resolveMasterKey } from "./security/crypto.js";
import { attachSecretAccessLog, startSecretAccessLog, stopSecretAccessLog } from "./security/secretAccess.js";
import { openStore, type Store } from "./store/db.js";
import { Schemas } from "../shared/schemas.js";

const USO = `Uso: npm run web:cuentas -- <admin|enlace|desbloquear|duena|lista> [--correo <correo>] [--nombre <nombre>]`;

export type CuentasResult = { ok: boolean; lines: string[] };

/** Lógica de la herramienta, separada de la entrada y salida para probarla. */
export async function runCuentas(argv: string[], deps: { config: ReturnType<typeof loadConfig>; store: Store }): Promise<CuentasResult> {
  const { config, store } = deps;
  const { positionals, values } = parseArgs({ args: argv, allowPositionals: true, options: { correo: { type: "string" }, nombre: { type: "string" } } });
  const cmd = positionals[0];
  const fail = (...lines: string[]): CuentasResult => ({ ok: false, lines });
  const emailOk = values.correo ? Schemas.newUser.shape.email.safeParse(values.correo) : null;
  const email = emailOk?.success ? emailOk.data : null;
  const multiNote = config.tenancy === "multi" ? [] : ["Esta instalación está en modo single: el inicio de sesión con contraseña aplica con LINKY_WEB_TENANCY=multi."];
  const linkLines = (link: string, expiresAt: number) => [
    `Enlace de un solo uso (vence en ${Math.round((expiresAt - Date.now()) / 3600_000)} h): ${link}`,
    "Entrégalo solo a esa persona. Al abrirlo fija su contraseña; el enlace deja de servir.",
    ...multiNote,
  ];

  if (cmd === "lista") {
    const users = await store.listUsers();
    if (!users.length) return { ok: true, lines: ["No hay cuentas."] };
    return { ok: true, lines: users.map((u) => `${u.role.padEnd(6)} ${u.disabledAt ? "desactivada" : "activa     "} ${u.email ?? "(sin correo)"} ${u.name}`) };
  }
  if (!["admin", "enlace", "desbloquear", "duena"].includes(cmd ?? "")) return fail(USO);
  if (!email) return fail("Falta --correo con un correo válido.", USO);

  if (cmd === "admin") {
    const name = values.nombre?.trim() ?? "";
    if (!name || name.length > 200) return fail("Falta --nombre (hasta 200 caracteres).", USO);
    if (await store.userByEmail(email)) return fail("Ya hay una cuenta con ese correo. Para un enlace nuevo usa: enlace --correo …");
    const u = await store.createUser(name, email, "admin");
    const l = await issueLink(config, store, u.id);
    await store.audit(null, "cuentas.admin.created", `persona ${u.id}`);
    return { ok: true, lines: [`Cuenta admin creada para ${email}.`, ...linkLines(l.link, l.expiresAt)] };
  }

  if (cmd === "duena") {
    const owner = await store.owner();
    if (!owner) return fail("No hay dueña del equipo en esta base.");
    const other = await store.userByEmail(email);
    if (other && other.id !== owner.id) return fail("Ese correo ya es de otra cuenta.");
    await store.updateUser(owner.id, { email, disabledAt: null });
    const l = await issueLink(config, store, owner.id);
    await store.audit(null, "cuentas.owner.email", `persona ${owner.id}`);
    return { ok: true, lines: [`La dueña del equipo queda con el correo ${email}.`, ...linkLines(l.link, l.expiresAt)] };
  }

  const u = await store.userByEmail(email);
  if (!u) return fail("No hay una cuenta con ese correo.");
  await store.clearThrottle(accountKey(normalizeEmail(email)));
  if (cmd === "desbloquear") {
    await store.audit(null, "cuentas.unlocked", `persona ${u.id}`);
    return { ok: true, lines: [`${email} queda desbloqueada.`] };
  }
  if (u.disabledAt) return fail("La cuenta está desactivada. Un admin la reactiva en Personas.");
  const l = await issueLink(config, store, u.id);
  await store.audit(null, "cuentas.link", `persona ${u.id}`);
  return { ok: true, lines: [`Enlace nuevo para ${email} (también queda desbloqueada).`, ...linkLines(l.link, l.expiresAt)] };
}

async function main() {
  // Accesos a secretos de esta herramienta (clave maestra): a la auditoría de la web.
  startSecretAccessLog();
  const config = loadConfig();
  const store = await openStore(config.dataDir, new KeyRing(await resolveMasterKey(config.masterKey, config.masterKeySource)), config.database);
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
