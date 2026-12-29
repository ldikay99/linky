/**
 * `linky doctor`: estado de TODO en una llamada, con el arreglo exacto para cada problema.
 * Pensado para que la IA sepa qué falta sin probar comando por comando. No escribe nada.
 * Las comprobaciones corren a la vez y salen siempre en el mismo orden: el total es lo que tarde la más lenta.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { AzureSessionExpiredError } from "../azure/client.js";
import { loadAzureOrgs } from "../azure/orgs.js";
import { checkHuCeco } from "../azure/cecoHus.js";
import { writeScope } from "../azure/scope.js";
import { resolveLeaderTags } from "./reportCmd.js";
import { checkSprintRules } from "../azure/sprintRules.js";
import { todayYmd } from "../planning/dates.js";
import { lastGoogleSession, rememberGoogleSession } from "../browser/googleState.js";
import { browserForbidden, openSharedBrowser } from "../browser/shared.js";
import { findOrphanBrowsers } from "../browser/cleanup.js";
import { loadIcalAddress, probeIcal } from "../calendar/ical.js";
import { googleAccount, hasGoogleSession } from "../chat/browser.js";
import { loadChatConfig } from "../chat/config.js";
import { chatWebhook } from "../chat/webhook.js";
import { extraFailure, extraFix, loadGoogleExtras, type ExtraVia } from "../google/accounts.js";
import { googleLink } from "../google/api.js";
import { bridgeNotice, loadBridge } from "../google/bridge.js";
import { googleAccessToken, GoogleAuthError } from "../google/oauth.js";
import { listAzureRepos } from "../dev/azureRepos.js";
import { loadDevConfig } from "../dev/git.js";
import { openRiporHttp, RiporSessionExpiredError } from "../ripor/http/index.js";
import { describeRiporSession, loadRiporSession, resolveRiporSecretStore } from "../ripor/http/session.js";
import { loadOrEmptyRiporProfile, loadRiporProfile } from "../ripor/profileStore.js";
import { loadRiporJournal, riporJournalBlocksMutations } from "../ripor/journal.js";
import { patReminderOf, profileOrNull } from "../profile/auto.js";
import { errorLine } from "../security/redact.js";
import { resolveAzureAccess, whoAmI } from "./azureCmd.js";

/**
 * Por qué no está bien, para que quien lo muestra no confunda "no está conectado" con "no respondió":
 * falta (nunca se conectó), vencida (la credencial ya no sirve), sin_respuesta (el servicio no contestó: lo conectado
 * sigue ahí) o revisar (conectado, pero con algo por resolver).
 */
export type Fallo = "falta" | "vencida" | "sin_respuesta" | "revisar";
export type Check = {
  area: string;
  ok: boolean;
  detail: string;
  fix?: string;
  fallo?: Fallo;
  /** Solo el puente de Google: se actualiza por el navegador, mientras la persona tiene Linky abierta. */
  navegador?: boolean;
  /** Cuenta con la que quedó conectado (nombre o correo). */
  cuenta?: string;
  /** Solo una cuenta de Google adicional: cómo está conectada. */
  forma?: ExtraVia;
  /** Vencimiento de la credencial (YYYY-MM-DD), si se conoce. */
  vence?: string;
};

/** Partes que se pueden revisar por separado (`doctor --only <parte>`). "avisos" es lo que no es de un conector. */
export const DOCTOR_PARTS = ["azure", "google", "ripor", "chat", "dev", "github", "avisos"] as const;
export type DoctorPart = (typeof DOCTOR_PARTS)[number];

/** La credencial no sirve, o el servicio no contestó: lo segundo no significa que la persona esté desconectada. */
function falloDe(e: unknown): Fallo {
  if (e instanceof AzureSessionExpiredError || e instanceof RiporSessionExpiredError) return "vencida";
  if (e instanceof GoogleAuthError) return e.kind;
  const text = String((e as Error)?.message ?? e);
  if (/credencial no válida|ya no funciona|HTTP 40[13]/i.test(text)) return "vencida";
  return "sin_respuesta";
}

async function attempt(area: string, fn: () => Promise<Omit<Check, "area">>): Promise<Check> {
  try {
    return { area, ...(await fn()) };
  } catch (e) {
    return { area, ok: false, detail: errorLine(e, 200), fallo: falloDe(e) };
  }
}

/**
 * Sesión de Ripor comprobada contra Ripor. Vencida, se renueva sola con la sesión de Google del navegador de Linky; sin
 * abrirlo (`browser: false`) solo se dice si esa renovación será posible.
 */
async function checkRiporSession(dataDir: string | undefined, browser: boolean, beforeBrowser?: Promise<unknown> | null): Promise<Omit<Check, "area">> {
  const store = await resolveRiporSecretStore();
  const s = describeRiporSession(await loadRiporSession(store));
  const fix = "npm run linky -- ripor login";
  if (!s.present) return { ok: false, detail: "Sin sesión", fix, fallo: "falta" };
  const good = { ok: true, detail: `sesión activa (${s.source}); se renueva sola al usarla`, ...(s.email ? { cuenta: s.email } : {}) };
  if (process.env.LINKY_RIPOR_MODE === "mock") return good;
  const profile = await loadOrEmptyRiporProfile(dataDir);
  try {
    await (await openRiporHttp(profile, { store })).client.getPageData();
    return good;
  } catch (e) {
    if (falloDe(e) !== "vencida") return { ...good, ok: false, detail: `Ripor no respondió: ${errorLine(e, 160)}`, fallo: "sin_respuesta" };
    // Sin navegador, sin sesión de Google o si Ripor pide algo más, no se puede renovar: entonces sí venció.
    if (browser) {
      await beforeBrowser;
      const renewed = await import("./riporHttp.js").then((m) => m.openRiporHttpFresh(profile)).then(() => true, () => false);
      if (renewed) return good;
    } else if ((await lastGoogleSession(dataDir))?.ok) return { ...good, detail: "sesión vencida; se renueva sola con tu sesión de Google al usarla" };
    return { ...good, ok: false, detail: "La sesión de Ripor venció", fix, fallo: "vencida" };
  }
}

export async function runDoctor(opts: { dataDir?: string; skipBrowser?: boolean; only?: DoctorPart[] }): Promise<{ ok: boolean; checks: Check[] }> {
  const checks: Array<Check | Promise<Check | null>> = [];
  const want = (p: DoctorPart) => !opts.only || opts.only.includes(p);
  const major = Number(process.versions.node.split(".")[0]);
  if (want("avisos")) {
    // Node 24 sigue en mantenimiento y funciona; la versión objetivo (engines, CI y Docker) es Node 26 LTS.
    checks.push({
      area: "node",
      ok: major >= 24,
      detail: major >= 26 ? `Node ${process.versions.node}` : `Node ${process.versions.node} (recomendado: Node 26 LTS)`,
      fix: major >= 24 ? undefined : "Instala Node.js 26 (LTS)",
    });
    if (!browserForbidden()) {
      checks.push(
        attempt("navegador", async () => {
          // Solo se ubica: cargarlo ocupa el proceso un segundo y no hace falta para saber que está instalado.
          createRequire(import.meta.url).resolve("playwright-core");
          return { ok: true, detail: "playwright-core instalado (solo para logins y Google)" };
        }),
      );
    }
    checks.push(
      attempt("llavero", async () => {
        const store = await resolveRiporSecretStore();
        await store.get("linky-doctor", "probe");
        return { ok: true, detail: `secretos en ${store.backend}` };
      }),
    );
  }

  // Procesos huérfanos (navegadores de Linky que quedaron vivos). Empieza ya y corre a la vez que lo demás; lo que abre
  // un navegador espera a que termine: ese navegador es de este comando y no debe contarse como huérfano.
  const processes = want("avisos")
    ? attempt("procesos", async () => {
        const orphans = await findOrphanBrowsers(opts.dataDir);
        return orphans.length
          ? { ok: false, detail: `${orphans.length} navegador(es) de Linky huérfanos`, fix: "npm run linky -- cleanup" }
          : { ok: true, detail: "sin navegadores huérfanos" };
      })
    : null;

  const reg = await loadAzureOrgs(opts.dataDir);
  if (want("azure")) {
    // Azure: cada organización conectada + perfil de trabajo + vencimiento del PAT.
    if (!reg.orgs.length) {
      checks.push({ area: "azure", ok: false, detail: "Sin organizaciones conectadas", fix: "npm run linky -- azure connect --org https://dev.azure.com/<org> --primary", fallo: "falta" });
    }
    for (const o of reg.orgs) {
      const vence = o.expiresOn ? { vence: o.expiresOn } : {};
      checks.push(
        attempt(`azure ${o.organizationUrl}${reg.primary === o.organizationUrl ? " (principal)" : ""}`, async () => {
          const access = await resolveAzureAccess({ org: o.organizationUrl, dataDir: opts.dataDir });
          const cuenta = await whoAmI(access.organizationUrl, access.auth);
          return { ok: true, detail: `${access.method}: ${cuenta}`, ...(cuenta ? { cuenta } : {}) };
        }).then((c) => (c.ok ? { ...c, ...vence } : { ...c, ...vence, fix: `npm run linky -- azure connect --org ${o.organizationUrl}` })),
      );
    }
    // El perfil se arma aquí si falta. Sin él, lo que pasa es el token, y eso ya lo dice la fila de su organización.
    checks.push(
      profileOrNull(opts.dataDir).then((profile): Check | null => {
        if (!profile) return null;
        const r = patReminderOf(profile, reg);
        return {
          area: "azure perfil",
          ok: !r || r.level === "ok",
          detail: `${profile.azure.project ?? "Sin actividad en Azure todavía: el proyecto se completa solo"}${r ? ` · PAT: ${r.message}` : ""}`,
          ...(r && r.level !== "ok" ? { fix: "Crea un PAT nuevo (Full access, 90 días) y ejecuta azure connect", fallo: "revisar" as const } : {}),
        };
      }),
    );
  }

  if (want("avisos") && reg.orgs.length) {
    // Reglas del área sobre el sprint actual (AREA_RULES). Informativo: no hace fallar el diagnóstico.
    checks.push(
      attempt("azure sprint", async () => {
        const access = await resolveAzureAccess({ dataDir: opts.dataDir });
        const rp0 = await loadRiporProfile(opts.dataDir);
        const r = await checkSprintRules({ organizationUrl: access.organizationUrl, auth: access.auth, todayYmd: todayYmd(), extraHolidays: rp0?.extraHolidays, leaderTags: await resolveLeaderTags(null, opts.dataDir) });
        if (!r.sprints.length) return { ok: true, detail: r.avisos[0] ?? "Sin sprint actual con Tasks suyas" };
        // E10 es informativa: no cuenta como incumplimiento.
        const found = r.hallazgos.filter((h) => h.nivel !== "info");
        if (!found.length) return { ok: true, detail: `${r.sprints.map((s) => `${s.sprint} (${s.tasks} Tasks)`).join(", ")}: cumple las reglas del área sobre el sprint (detalle: report rules)` };
        return { ok: false, detail: found.map((h) => h.mensaje).join(" | "), fix: [...new Set(found.map((h) => h.arreglo))].join(" · ") };
      }),
    );
    // Regla del área: HU con código mal formado o centro de costo que no corresponde. Informativo.
    checks.push(
      attempt("azure ceco", async () => {
        const access = await resolveAzureAccess({ dataDir: opts.dataDir });
        const found = await checkHuCeco({ organizationUrl: access.organizationUrl, auth: access.auth });
        return found.length
          ? { ok: false, detail: found.map((f) => f.mensaje).join(" | "), fix: [...new Set(found.map((f) => f.arreglo))].join(" · ") }
          : { ok: true, detail: "Las HU con Tasks suyas tienen un solo CECO y es coherente con el proyecto" };
      }),
    );
  }

  if (want("ripor")) {
    // Ripor: setup + sesión (comprobada contra Ripor) + journal.
    const sesion = attempt("ripor sesión", () => checkRiporSession(opts.dataDir, !opts.skipBrowser, processes));
    checks.push(
      // Con la sesión comprobada, lo que falte sale del último día reportado.
      sesion.then(async (s): Promise<Check> => {
        const rp = s.ok ? await import("./riporHttp.js").then((m) => m.currentRiporProfile(opts.dataDir)) : await loadRiporProfile(opts.dataDir);
        if (rp?.setupComplete) return { area: "ripor setup", ok: true, detail: `${rp.areaProject?.label} · ${rp.defaultTaskLabel} · ${rp.defaultTransport?.label}` };
        return s.ok
          ? { area: "ripor setup", ok: false, detail: "Sin un día reportado reciente de dónde tomar el proyecto de área, la tarea y el transporte: elígelos", fix: "npm run linky -- ripor catalog && ripor setup --answers …", fallo: "falta" }
          : { area: "ripor setup", ok: false, detail: "El proyecto de área, la tarea y el transporte salen de tu último día reportado al conectar Ripor", fix: "npm run linky -- ripor login", fallo: "falta" };
      }),
    );
    checks.push(sesion);
    const journal = riporJournalBlocksMutations(await loadRiporJournal(opts.dataDir));
    checks.push({ area: "ripor journal", ok: !journal.blocked, detail: journal.blocked ? journal.reason! : "sin operaciones pendientes", ...(journal.blocked ? { fix: "npm run linky -- ripor reconcile", fallo: "revisar" as const } : {}) });
  }

  if (processes) checks.push(processes);

  // Google: Calendar por la dirección iCal (sin navegador) y la sesión del navegador (Gmail, Chat, Calendar completo).
  let ical: Check | undefined;
  if (want("google")) {
    // Cuenta conectada con «Continuar con Google»: lee Calendar y Gmail sin navegador.
    const link = await googleLink();
    if (link) {
      checks.push(
        attempt("google cuenta", async () => {
          await googleAccessToken(link.account, link.client);
          return { ok: true, detail: "Calendar y Gmail con la cuenta conectada" };
        }).then((c) => ({ ...c, cuenta: link.account.email })),
      );
    }
    // Puente de Linky: lo último que reportó. Si dejó de hacerlo o Google no dio un permiso, no está bien.
    const bridge = link ? null : await loadBridge();
    if (bridge) {
      const denied = bridge.problemas;
      checks.push({
        area: "google puente",
        ok: !bridge.atrasado && !denied.length,
        detail: bridgeNotice(bridge) ?? (denied.length ? `Google no dio permiso para ${denied.join(", ")}` : "Calendar, Gmail y Hojas de cálculo por el Puente de Linky"),
        cuenta: bridge.cuenta,
        ...(bridge.navegador ? { navegador: true } : {}),
        ...(bridge.atrasado ? { fallo: "vencida" as const } : denied.length ? { fallo: "revisar" as const } : {}),
      });
    }
    const address = await resolveRiporSecretStore().then(loadIcalAddress, () => null);
    if (address) {
      const read = await attempt("google calendar", async () => {
        await probeIcal(address.url);
        return { ok: true, detail: `Calendar por la dirección iCal secreta (${address.calendarId})` };
      }).then((c) => ({ ...c, cuenta: address.calendarId, ...(c.ok ? {} : { fix: "npm run linky -- calendar connect" }) }));
      ical = read;
      checks.push(read);
    }
    if (link || bridge || browserForbidden()) {
      // Con la cuenta conectada el navegador no hace falta; en un servidor para otras personas, nunca se abre.
    } else if (!opts.skipBrowser) {
      checks.push(
        attempt("google", async () => {
          await processes; // este navegador es nuestro: no debe contarse como huérfano
          const ctx = await openSharedBrowser({ headless: true, dataDir: opts.dataDir });
          try {
            const ok = await hasGoogleSession(ctx);
            const cuenta = ok ? await googleAccount(ctx) : undefined;
            if (cuenta) await rememberGoogleSession(ok, opts.dataDir, cuenta);
            return ok
              ? { ok, detail: "sesión de Google activa (Chat, Calendar, Ripor con Google)", ...(cuenta ? { cuenta } : {}) }
              : { ok, detail: "Sin sesión de Google", fix: "npm run linky -- google login", fallo: "falta" };
          } finally {
            await ctx.close().catch(() => undefined);
          }
        }),
      );
    } else {
      // Sin abrir el navegador: lo último que vio un comando que sí lo abrió. Si nunca se ha visto, no se afirma nada.
      checks.push(
        lastGoogleSession(opts.dataDir).then((s) =>
          s
            ? { area: "google", ok: s.ok, detail: s.ok ? "sesión de Google activa la última vez que se usó" : "Sin sesión de Google", ...(s.cuenta ? { cuenta: s.cuenta } : {}), ...(s.ok ? {} : { fix: "npm run linky -- google login", fallo: "falta" as const }) }
            : null,
        ),
      );
    }
  }

  // Cuentas de Google adicionales (solo lectura): cada una se revisa por su lado, con su propio perfil o permiso.
  if (want("google")) {
    const extras = await loadGoogleExtras(opts.dataDir);
    if (extras.length) {
      const { EXTRA_READS, probeExtra } = await import("../google/extras.js");
      const store = await resolveRiporSecretStore();
      for (const x of extras) {
        checks.push(
          (async (): Promise<Check> => {
            const base = { area: `google adicional ${x.email}`, cuenta: x.email, forma: x.via };
            const lee = `${EXTRA_READS[x.via]}, solo lectura`;
            const fix = `npm run linky -- ${x.via === "ical" ? "calendar connect --extra" : `google login --account ${x.email}`}`;
            const expired = { ...base, ok: false, detail: `${x.email}: ${extraFix(x)}`, fix, fallo: "vencida" as const };
            const browser = !opts.skipBrowser && !browserForbidden();
            if (browser && x.via === "navegador") await processes; // ese navegador es de este comando, no un huérfano
            try {
              const ok = await probeExtra(store, x, { dataDir: opts.dataDir, browser });
              return ok === false ? expired : { ...base, ok: true, detail: lee };
            } catch (e) {
              return falloDe(e) === "vencida" ? expired : { ...base, ok: false, detail: `${x.email}: ${extraFailure(x, e).motivo}`, fallo: "sin_respuesta" };
            }
          })(),
        );
      }
    }
  }

  if (want("chat")) {
    const space = chatWebhook();
    const chat = space || browserForbidden() ? null : await loadChatConfig(opts.dataDir);
    const noGoogle = chat && (await lastGoogleSession(opts.dataDir))?.ok === false;
    checks.push(
      space
        ? { area: "chat", ok: true, detail: `${space.title} (enlace del espacio)`, cuenta: space.title }
        : !chat
        ? { area: "chat", ok: false, detail: "Sin chat de reporte (opcional)", fix: "npm run linky -- chat login", fallo: "falta" }
        : {
            area: "chat",
            ok: !noGoogle,
            detail: noGoogle ? "Chat elegido, pero sin sesión de Google para leerlo y escribir" : `${chat.target.title ?? chat.target.url}${Object.keys(chat.templates ?? {}).length ? " · plantilla propia" : " · plantilla por defecto"}`,
            ...(chat.target.title ? { cuenta: chat.target.title } : {}),
            ...(noGoogle ? { fix: "npm run linky -- google login", fallo: "vencida" as const } : {}),
          },
    );
  }

  // Repositorios (opcional): solo aparece si la persona vinculó alguno; sin repos, el conector queda como opcional.
  if (want("dev")) {
    const dev = await loadDevConfig(opts.dataDir).catch(() => null);
    const linked = dev?.azure ?? [];
    const total = linked.length + (dev?.repos.length ?? 0);
    if (total) {
      checks.push(
        attempt("dev", async () => {
          const lost: string[] = [];
          for (const org of new Set(linked.map((r) => r.org))) {
            const access = await resolveAzureAccess({ org, dataDir: opts.dataDir });
            const seen = new Set((await listAzureRepos({ organizationUrl: access.organizationUrl, auth: access.auth })).map((r) => r.id));
            lost.push(...linked.filter((r) => r.org === org && !seen.has(r.id)).map((r) => r.name));
          }
          const count = `${total} repositorio${total === 1 ? "" : "s"} vinculado${total === 1 ? "" : "s"}`;
          return lost.length
            ? { ok: false, detail: `${count}; tu token ya no ve ${lost.join(", ")}`, fix: "npm run linky -- dev azure", fallo: "revisar" }
            : { ok: true, detail: count };
        }),
      );
    }
  }
  // GitHub (opcional): cada cuenta conectada, con su acceso comprobado y su vencimiento si GitHub lo informa.
  if (want("github")) {
    const { GitHubAuthError, createGitHubClient, loadGitHubAccounts, readGitHubToken } = await import("../dev/github.js");
    const accounts = await loadGitHubAccounts(opts.dataDir).catch(() => []);
    if (accounts.length) {
      const store = await resolveRiporSecretStore();
      for (const acc of accounts) {
        checks.push(
          (async (): Promise<Check> => {
            const area = `github ${acc.host}/${acc.login}`;
            const fix = "npm run linky -- github connect";
            const base = { cuenta: acc.login, ...(acc.expiresOn ? { vence: acc.expiresOn } : {}) };
            try {
              const token = await readGitHubToken(store, acc);
              if (!token) return { area, ok: false, detail: "Sin su acceso guardado", fix, fallo: "falta", ...base };
              await createGitHubClient({ host: acc.host, token }).ok("/user");
              const soon = acc.expiresOn && Date.parse(`${acc.expiresOn}T23:59:59Z`) - Date.now() < 7 * 86_400_000;
              const total = [...acc.emails, ...acc.extraEmails].filter((e) => !/@users\.noreply\./.test(e)).length;
              return { area, ok: !soon, detail: soon ? `El acceso vence el ${acc.expiresOn}: conéctala de nuevo` : [`${total} correo${total === 1 ? "" : "s"}`, acc.privados === "si" ? "ve lo público y lo privado" : acc.privados === "segun-el-token" ? "ve los repos que le diste al token" : null, ...(acc.limites ?? [])].filter(Boolean).join(" · "), ...(soon ? { fix, fallo: "revisar" as const } : {}), ...base };
            } catch (e) {
              return { area, ok: false, detail: errorLine(e, 200), fix, fallo: e instanceof GitHubAuthError ? "vencida" : "sin_respuesta", ...base };
            }
          })(),
        );
      }
    }
  }
  if (want("avisos")) checks.push(linkyUpdateCheck());

  // "chat", las reglas del sprint y las actualizaciones son informativos: no hacen fallar el diagnóstico. Con la
  // dirección iCal, Calendar funciona sin la sesión del navegador: esa sesión (Gmail, Chat) también es informativa. Igual cada cuenta
  // de GitHub y las de Google adicionales: lo demás sigue funcionando sin ellas.
  const informative = new Set(["chat", "dev", "linky", "azure sprint", "azure ceco", "azure equipo", ...(ical?.ok ? ["google"] : [])]);
  const done = (await Promise.all(checks)).filter((c) => c !== null);
  return { ok: done.filter((c) => !informative.has(c.area) && !/^(github|google adicional) /.test(c.area)).every((c) => c.ok), checks: done };
}

/** Entre una consulta al repo remoto y la siguiente: `git fetch` tarda unos segundos y en la web lo pide cada persona. */
const FETCH_EVERY_MS = 10 * 60_000;

/**
 * Trae lo nuevo del remoto si la última vez fue hace más de FETCH_EVERY_MS (marca en la carpeta temporal, por copia de
 * Linky). Lo que falta por traer se cuenta siempre contra lo último traído.
 */
export async function fetchAtMostEvery(root: string, fetchNow: () => Promise<unknown>): Promise<boolean> {
  const mark = path.join(os.tmpdir(), `linky-fetch-${createHash("sha256").update(root).digest("hex").slice(0, 12)}`);
  const last = await stat(mark).then((s) => s.mtimeMs, () => 0);
  if (Date.now() - last < FETCH_EVERY_MS) return false;
  await fetchNow();
  await writeFile(mark, "").catch(() => undefined);
  return true;
}

/** ¿Hay arreglos nuevos de Linky en el repo remoto? (quien clonó no se entera solo). Solo lectura: git fetch. */
export async function linkyUpdateCheck(): Promise<Check> {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const git = async (args: string[], timeout = 15_000) => (await promisify(execFile)("git", args, { cwd: root, encoding: "utf8", timeout, windowsHide: true })).stdout.trim();
  try {
    await git(["rev-parse", "--abbrev-ref", "@{u}"], 5_000);
  } catch {
    return { area: "linky", ok: true, detail: "sin rama remota que seguir (no se comprueban actualizaciones)" };
  }
  try {
    await fetchAtMostEvery(root, () => git(["fetch", "--quiet"]));
    const behind = Number(await git(["rev-list", "--count", "HEAD..@{u}"], 5_000));
    return behind > 0
      ? { area: "linky", ok: false, detail: `Hay ${behind} cambio(s) nuevo(s) de Linky (arreglos y mejoras)`, fix: "git pull && npm install (con aprobación de la persona)" }
      : { area: "linky", ok: true, detail: "Linky está al día" };
  } catch {
    return { area: "linky", ok: true, detail: "no se pudo comprobar si hay actualizaciones (sin red o sin git)" };
  }
}
