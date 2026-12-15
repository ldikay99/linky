/**
 * `linky doctor`: estado de TODO en una llamada, con el arreglo exacto para cada problema.
 * Pensado para que la IA sepa qué falta sin probar comando por comando. No escribe nada.
 * Las comprobaciones corren a la vez y salen siempre en el mismo orden: el total es lo que tarde la más lenta.
 */
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { loadAzureOrgs } from "../azure/orgs.js";
import { checkHuCeco } from "../azure/cecoHus.js";
import { checkSprintRules } from "../azure/sprintRules.js";
import { todayYmd } from "../planning/dates.js";
import { lastGoogleSession } from "../browser/googleState.js";
import { openSharedBrowser } from "../browser/shared.js";
import { findOrphanBrowsers } from "../browser/cleanup.js";
import { loadIcalAddress } from "../calendar/ical.js";
import { hasGoogleSession } from "../chat/browser.js";
import { loadChatConfig } from "../chat/config.js";
import { loadDevConfig } from "../dev/git.js";
import { loadProfile } from "../profile/store.js";
import { describeRiporSession, loadRiporSession, resolveRiporSecretStore } from "../ripor/http/session.js";
import { loadRiporProfile } from "../ripor/profileStore.js";
import { loadRiporJournal, riporJournalBlocksMutations } from "../ripor/journal.js";
import { patReminderFor } from "../security/patLifecycle.js";
import { errorLine } from "../security/redact.js";
import { resolveAzureAccess, whoAmI } from "./azureCmd.js";

export type Check = { area: string; ok: boolean; detail: string; fix?: string };

async function attempt(area: string, fn: () => Promise<Omit<Check, "area">>): Promise<Check> {
  try {
    return { area, ...(await fn()) };
  } catch (e) {
    return { area, ok: false, detail: errorLine(e, 200) };
  }
}

export async function runDoctor(opts: { dataDir?: string; skipBrowser?: boolean }): Promise<{ ok: boolean; checks: Check[] }> {
  const checks: Array<Check | Promise<Check | null>> = [];
  const major = Number(process.versions.node.split(".")[0]);
  // Node 24 sigue en mantenimiento y funciona; la versión objetivo (engines, CI y Docker) es Node 26 LTS.
  checks.push({
    area: "node",
    ok: major >= 24,
    detail: major >= 26 ? `Node ${process.versions.node}` : `Node ${process.versions.node} (recomendado: Node 26 LTS)`,
    fix: major >= 24 ? undefined : "Instala Node.js 26 (LTS)",
  });

  checks.push(
    attempt("navegador", async () => {
      await import("playwright-core");
      return { ok: true, detail: "playwright-core instalado (solo para logins y Google)" };
    }),
  );

  checks.push(
    attempt("llavero", async () => {
      const store = await resolveRiporSecretStore();
      await store.get("linky-doctor", "probe");
      return { ok: true, detail: `secretos en ${store.backend}` };
    }),
  );

  // Azure: cada organización conectada + perfil de trabajo + vencimiento del PAT.
  const reg = await loadAzureOrgs(opts.dataDir);
  if (!reg.orgs.length) {
    checks.push({ area: "azure", ok: false, detail: "Sin organizaciones conectadas", fix: "npm run linky -- azure connect --org https://dev.azure.com/<org> --primary" });
  }
  for (const o of reg.orgs) {
    checks.push(
      attempt(`azure ${o.organizationUrl}${reg.primary === o.organizationUrl ? " (principal)" : ""}`, async () => {
        const access = await resolveAzureAccess({ org: o.organizationUrl, dataDir: opts.dataDir });
        return { ok: true, detail: `${access.method}: ${await whoAmI(access.organizationUrl, access.auth)}` };
      }).then((c) => (c.ok ? c : { ...c, fix: `npm run linky -- azure connect --org ${o.organizationUrl}` })),
    );
  }
  const profile = await loadProfile(opts.dataDir);
  if (!profile) {
    checks.push({ area: "azure perfil", ok: false, detail: "Sin onboarding de Azure (proyecto, rol, horario)", fix: "npm run linky -- onboarding --answers <json>" });
  } else {
    const r = patReminderFor(profile.patLifecycle);
    checks.push({
      area: "azure perfil",
      ok: !r || r.level === "ok",
      detail: `${profile.azure.project}${r ? ` · PAT: ${r.message}` : ""}`,
      fix: r && r.level !== "ok" ? "Crea un PAT nuevo (Full access, 90 días) y ejecuta azure connect + onboarding" : undefined,
    });
  }

  // Reglas del área sobre el sprint actual (E5, A4, E8, A7, MISMO_DIA, TARGET_SPRINT, ENTREGA_REAL). Informativo: no hace fallar el diagnóstico.
  if (reg.orgs.length) {
    checks.push(
      attempt("azure sprint", async () => {
        const access = await resolveAzureAccess({ dataDir: opts.dataDir });
        const rp0 = await loadRiporProfile(opts.dataDir);
        const r = await checkSprintRules({ organizationUrl: access.organizationUrl, auth: access.auth, todayYmd: todayYmd(), extraHolidays: rp0?.extraHolidays });
        if (!r.sprints.length) return { ok: true, detail: r.avisos[0] ?? "Sin sprint actual con Tasks suyas" };
        if (!r.hallazgos.length) return { ok: true, detail: `${r.sprints.map((s) => `${s.sprint} (${s.tasks} Tasks)`).join(", ")}: cumple las reglas del área sobre el sprint (detalle: report rules)` };
        return { ok: false, detail: r.hallazgos.map((h) => h.mensaje).join(" | "), fix: [...new Set(r.hallazgos.map((h) => h.arreglo))].join(" · ") };
      }),
    );
  }

  // Regla del área: HU con código mal formado o centro de costo que no corresponde. Informativo.
  if (reg.orgs.length) {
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

  // Ripor: setup + sesión + journal.
  const rp = await loadRiporProfile(opts.dataDir);
  checks.push(
    rp?.setupComplete
      ? { area: "ripor setup", ok: true, detail: `${rp.areaProject?.label} · ${rp.defaultTaskLabel} · ${rp.defaultTransport?.label}` }
      : { area: "ripor setup", ok: false, detail: "Sin setup de Ripor", fix: "npm run linky -- ripor catalog --from-date <día ya reportado> && ripor setup --answers …" },
  );
  checks.push(
    attempt("ripor sesión", async () => {
      const s = describeRiporSession(await loadRiporSession(await resolveRiporSecretStore()));
      return s.present
        ? { ok: true, detail: `sesión guardada (${s.source}); se renueva sola al usarla` }
        : { ok: false, detail: "Sin sesión", fix: "npm run linky -- ripor login" };
    }),
  );
  const journal = riporJournalBlocksMutations(await loadRiporJournal(opts.dataDir));
  checks.push({ area: "ripor journal", ok: !journal.blocked, detail: journal.blocked ? journal.reason! : "sin operaciones pendientes", fix: journal.blocked ? "npm run linky -- ripor reconcile" : undefined });

  // Procesos huérfanos (navegadores de Linky que quedaron vivos).
  const processes = attempt("procesos", async () => {
      const orphans = findOrphanBrowsers(opts.dataDir);
      return orphans.length
        ? { ok: false, detail: `${orphans.length} navegador(es) de Linky huérfanos`, fix: "npm run linky -- cleanup" }
        : { ok: true, detail: "sin navegadores huérfanos" };
  });
  checks.push(processes);

  // Google: Calendar por la dirección iCal (sin navegador) y la sesión del navegador (Gmail, Chat, Calendar completo).
  const ical = attempt("google calendar", async () => {
    const address = await loadIcalAddress(await resolveRiporSecretStore());
    return address ? { ok: true, detail: `Calendar por la dirección iCal secreta (${address.calendarId})` } : { ok: false, detail: "Sin dirección iCal" };
  });
  checks.push(ical.then((c) => (c.ok ? c : null)));
  if (!opts.skipBrowser) {
    checks.push(
      attempt("google", async () => {
        await processes; // este navegador es nuestro: no debe contarse como huérfano
        const ctx = await openSharedBrowser({ headless: true, dataDir: opts.dataDir });
        try {
          const ok = await hasGoogleSession(ctx);
          return ok ? { ok, detail: "sesión de Google activa (Chat, Calendar, Ripor con Google)" } : { ok, detail: "Sin sesión de Google", fix: "npm run linky -- google login" };
        } finally {
          await ctx.close().catch(() => undefined);
        }
      }),
    );
  }
  if (opts.skipBrowser) {
    // Sin abrir el navegador: lo último que vio un comando que sí lo abrió. Si nunca se ha visto, no se afirma nada.
    checks.push(
      lastGoogleSession(opts.dataDir).then((s) =>
        s ? { area: "google", ok: s.ok, detail: s.ok ? "sesión de Google activa la última vez que se usó" : "Sin sesión de Google", ...(s.ok ? {} : { fix: "npm run linky -- google login" }) } : null,
      ),
    );
  }
  const chat = await loadChatConfig(opts.dataDir);
  checks.push(
    chat
      ? { area: "chat", ok: true, detail: `${chat.target.title ?? chat.target.url}${Object.keys(chat.templates ?? {}).length ? " · plantilla propia" : " · plantilla por defecto"}` }
      : { area: "chat", ok: false, detail: "Sin chat de reporte (opcional)", fix: "npm run linky -- chat login" },
  );

  // Repositorios (opcional): solo aparece si la persona vinculó alguno; sin repos, el conector queda como opcional.
  const dev = await loadDevConfig(opts.dataDir).catch(() => null);
  const devCount = (dev?.azure?.length ?? 0) + (dev?.repos.length ?? 0);
  if (devCount) checks.push({ area: "dev", ok: true, detail: `${devCount} repositorio${devCount === 1 ? "" : "s"} vinculado${devCount === 1 ? "" : "s"}` });
  checks.push(linkyUpdateCheck());

  // "chat", las reglas del sprint y las actualizaciones son informativos: no hacen fallar el diagnóstico. Con la
  // dirección iCal, Calendar funciona sin la sesión del navegador: esa sesión (Gmail, Chat) también es informativa.
  const informative = new Set(["chat", "dev", "linky", "azure sprint", "azure ceco", ...((await ical).ok ? ["google"] : [])]);
  const done = (await Promise.all(checks)).filter((c) => c !== null);
  return { ok: done.filter((c) => !informative.has(c.area)).every((c) => c.ok), checks: done };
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
    await git(["fetch", "--quiet"]);
    const behind = Number(await git(["rev-list", "--count", "HEAD..@{u}"], 5_000));
    return behind > 0
      ? { area: "linky", ok: false, detail: `Hay ${behind} cambio(s) nuevo(s) de Linky (arreglos y mejoras)`, fix: "git pull && npm install (con aprobación de la persona)" }
      : { area: "linky", ok: true, detail: "Linky está al día" };
  } catch {
    return { area: "linky", ok: true, detail: "no se pudo comprobar si hay actualizaciones (sin red o sin git)" };
  }
}
