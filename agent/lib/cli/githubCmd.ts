/**
 * GitHub como conector de solo lectura: «Conectar con GitHub» con un código (inicio por dispositivo de la aplicación OAuth del área) o,
 * como alterna, un token pegado con entrada oculta. Varias cuentas por persona (de empresa y personal) y GitHub Enterprise por su
 * dirección. Lo que encuentra sale en `dev day`, `linky day` y la propuesta de horas, junto con Azure Repos.
 */
import {
  githubClientId,
  GITHUB_TOKEN_INPUT_ENV,
  GitHubAuthError,
  accountKey,
  clearDevicePending,
  createGitHubClient,
  deleteGitHubToken,
  describeToken,
  forgetGitHubCache,
  githubHost,
  loadGitHubAccounts,
  pollDeviceFlow,
  readDevicePending,
  readGitHubToken,
  saveDevicePending,
  saveGitHubAccounts,
  saveGitHubToken,
  startDeviceFlow,
  type GitHubAccount,
  READ_ONLY_LINE,
} from "../dev/github.js";
import { resolveRiporSecretStore } from "../ripor/http/session.js";
import { readHiddenPrompt } from "../security/hiddenInput.js";
import { errorLine } from "../security/redact.js";
import type { SecretStore } from "../security/secretStore.js";
import type { Argv } from "./args.js";
import { LinkyError, printJson, printUsage } from "./output.js";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const view = (a: GitHubAccount) => ({
  cuenta: a.login,
  servidor: a.host,
  ...(a.name ? { nombre: a.name } : {}),
  correos: a.emails,
  correosAgregados: a.extraEmails,
  ...(a.expiresOn ? { vence: a.expiresOn } : {}),
  privados: a.privados === "si" ? "sí" : a.privados === "no" ? "no (solo lo público)" : a.privados === "segun-el-token" ? "los repos que le diste al token" : "sin dato",
  ...(a.limites?.length ? { noAlcanza: a.limites } : {}),
  soloLectura: READ_ONLY_LINE,
  forma: a.tokenKind === "oauth" ? "Conectar con GitHub" : "token",
});


/** Guarda una cuenta con su token, después de comprobarlo contra GitHub. */
async function keep(store: SecretStore, host: string, token: string, dataDir?: string) {
  const me = await describeToken({ host, token }).catch((e: unknown) => {
    if (e instanceof GitHubAuthError) throw new LinkyError("GitHub no aceptó ese token: revisa que esté completo y no haya vencido.");
    throw e;
  });
  const accounts = await loadGitHubAccounts(dataDir);
  const before = accounts.find((x) => accountKey(x) === accountKey(me));
  const { emailsNote, ...fields } = me;
  const account: GitHubAccount = { ...fields, extraEmails: before?.extraEmails ?? [], connectedAt: new Date().toISOString() };
  await saveGitHubToken(store, account, token);
  await saveGitHubAccounts([...accounts.filter((x) => accountKey(x) !== accountKey(account)), account], dataDir);
  await forgetGitHubCache(account, dataDir);
  return { ok: true, ...view(account), ...(emailsNote ? { aviso: emailsNote } : {}), backend: store.backend };
}

/** Empieza «Conectar con GitHub»: devuelve el código corto y la página donde escribirlo. El código de sondeo queda cifrado. */
async function deviceStart(store: SecretStore, host: string) {
  const id = githubClientId(host);
  if (!id) throw new LinkyError(host === "github.com" ? "«Conectar con GitHub» está apagado en esta instalación: conecta con un token." : `Con ${host}, conecta con un token: «Conectar con GitHub» es para github.com.`, `npm run linky -- github connect --token${host === "github.com" ? "" : ` --url https://${host}`}`);
  const s = await startDeviceFlow({ host, clientId: id });
  await saveDevicePending(store, { host, device: s.device, interval: s.interval, expiresAt: Date.now() + s.expiresIn * 1000 });
  return { estado: "esperando", codigo: s.code, enlace: s.url, intervalo: s.interval, venceEn: s.expiresIn, soloLectura: READ_ONLY_LINE, siguiente: "La persona abre el enlace, escribe el código y autoriza; luego github device --check." };
}

/** Una revisión: conectado, todavía esperando (con el intervalo que pide GitHub) o un error claro. */
async function deviceCheck(store: SecretStore, host: string, dataDir?: string) {
  const p = await readDevicePending(store, host);
  if (!p) throw new LinkyError("No hay una conexión con GitHub en curso: empieza de nuevo.", "npm run linky -- github device");
  if (Date.now() > p.expiresAt) {
    await clearDevicePending(store, host);
    throw new LinkyError("El código de GitHub venció sin que se autorizara: empieza de nuevo.", "npm run linky -- github device");
  }
  let r;
  try {
    r = await pollDeviceFlow({ host, clientId: githubClientId(host), device: p.device });
  } catch (e) {
    await clearDevicePending(store, host);
    throw e;
  }
  if ("pending" in r) {
    const interval = r.slowDown ? (r.interval ?? p.interval + 5) : p.interval;
    if (interval !== p.interval) await saveDevicePending(store, { ...p, interval });
    return { estado: "esperando", intervalo: interval };
  }
  await clearDevicePending(store, host);
  return { estado: "conectado", ...(await keep(store, host, r.token, dataDir)) };
}

function pick(accounts: GitHubAccount[], a: Argv): GitHubAccount {
  const who = a.arg("--account")?.trim().toLowerCase();
  const host = a.arg("--url") ? githubHost(a.arg("--url")) : undefined;
  const found = accounts.filter((x) => (!who || x.login.toLowerCase() === who) && (!host || x.host === host));
  if (!accounts.length) throw new LinkyError("Sin cuentas de GitHub conectadas.", "npm run linky -- github connect");
  if (!found.length) throw new Error(`No hay una cuenta de GitHub conectada como ${who ?? host}.`);
  if (found.length > 1) throw new Error(`Hay ${found.length} cuentas de GitHub: indica cuál con --account <login> (${found.map((x) => x.login).join(", ")}).`);
  return found[0];
}

export async function runGitHubCommand(sub: string | undefined, a: Argv, dataDir?: string): Promise<void> {
  const store = await resolveRiporSecretStore();
  const host = githubHost(a.arg("--url"));

  if (sub === "connect") {
    // Un token (alterna): entrada oculta o, sin terminal, la variable de un solo uso.
    const fromEnv = process.env[GITHUB_TOKEN_INPUT_ENV]?.trim();
    delete process.env[GITHUB_TOKEN_INPUT_ENV];
    if (fromEnv || a.has("--token") || !githubClientId(host)) {
      const token = fromEnv || (await readHiddenPrompt(`Token de GitHub para ${host} (no se mostrará): `));
      printJson(await keep(store, host, token, dataDir));
      return;
    }
    // «Conectar con GitHub»: el código en pantalla y esperar a que la persona autorice.
    const s = await deviceStart(store, host);
    process.stderr.write(`\nAbre ${s.enlace} y escribe el código ${s.codigo}\n${READ_ONLY_LINE} Esperando la autorización…\n`);
    for (let wait = s.intervalo; ; ) {
      await new Promise((r) => setTimeout(r, wait * 1000));
      const r = await deviceCheck(store, host, dataDir);
      if (r.estado === "conectado") return printJson(r);
      wait = (r as { intervalo?: number }).intervalo ?? wait;
    }
  }

  if (sub === "device") {
    printJson(a.has("--check") ? await deviceCheck(store, host, dataDir) : await deviceStart(store, host));
    return;
  }

  if (sub === "status") {
    const accounts = await loadGitHubAccounts(dataDir);
    const rows = await Promise.all(
      accounts.map(async (x) => {
        try {
          const token = await readGitHubToken(store, x);
          if (!token) return { ...view(x), estado: "sin token: conéctala de nuevo" };
          const r = await createGitHubClient({ host: x.host, token }).ok("/rate_limit");
          const left = (r.json as { resources?: { search?: { remaining?: number } } })?.resources?.search?.remaining;
          return { ...view(x), estado: "ok", ...(left !== undefined ? { busquedasDisponibles: left } : {}) };
        } catch (e) {
          return { ...view(x), estado: e instanceof GitHubAuthError ? "el token no funciona: conéctala de nuevo" : `sin respuesta (${errorLine(e)})` };
        }
      }),
    );
    printJson({ cuentas: rows, conectarConCodigo: Boolean(githubClientId(host)) });
    return;
  }

  if (sub === "emails") {
    const accounts = await loadGitHubAccounts(dataDir);
    const add = a.all("--add").map((e) => e.trim().toLowerCase());
    const remove = a.all("--remove").map((e) => e.trim().toLowerCase());
    if (!add.length && !remove.length) {
      printJson({ cuentas: accounts.map((x) => ({ cuenta: x.login, servidor: x.host, correos: x.emails, correosAgregados: x.extraEmails })) });
      return;
    }
    for (const e of add) if (!EMAIL.test(e)) throw new Error(`Correo no válido: ${e}`);
    const target = pick(accounts, a);
    const next = { ...target, extraEmails: [...new Set([...target.extraEmails, ...add])].filter((e) => !remove.includes(e) && !target.emails.includes(e)) };
    await saveGitHubAccounts(accounts.map((x) => (accountKey(x) === accountKey(target) ? next : x)), dataDir);
    await forgetGitHubCache(next, dataDir);
    printJson({ ok: true, cuenta: next.login, correos: next.emails, correosAgregados: next.extraEmails });
    return;
  }

  if (sub === "disconnect") {
    const accounts = await loadGitHubAccounts(dataDir);
    const gone = a.has("--all") ? accounts : [pick(accounts, a)];
    for (const x of gone) {
      await deleteGitHubToken(store, x);
      await forgetGitHubCache(x, dataDir);
    }
    const keys = new Set(gone.map(accountKey));
    await saveGitHubAccounts(accounts.filter((x) => !keys.has(accountKey(x))), dataDir);
    printJson({ ok: true, desconectadas: gone.map((x) => x.login), aviso: "Para quitar también el acceso en GitHub: Settings → Applications (o borra el token en Developer settings)." });
    return;
  }

  printUsage(`linky github <connect|device|status|emails|disconnect>   (opcional: si desarrollas y subes a GitHub)
  ${READ_ONLY_LINE}
  connect [--url https://github.tu-empresa.com]   «Conectar con GitHub»: muestra un código y espera la autorización; ve todo lo de la cuenta
  connect --token [--url …]                  con un token (fine-grained o clásico), con entrada oculta: ve lo que el token permita
  device [--url …]                           empieza «Conectar con GitHub» y devuelve el código (para el asistente y la web)
  device --check [--url …]                   revisa si la persona ya autorizó
  status                                     cuentas conectadas, si su acceso funciona y cuándo vence
  emails [--account <login>] [--add <correo>]… [--remove <correo>]…   correos con que haces commits
  disconnect --account <login> [--url …] | --all   olvida una cuenta (o todas) y su acceso`, sub);
}
