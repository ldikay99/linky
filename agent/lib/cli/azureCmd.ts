/**
 * Comandos Azure de conexión y lectura, multi-organización:
 * connect (PAT por org) | login (sesión web) | orgs | use | session | logout | activity.
 */
import { readDayActivity, type DayActivityReport } from "../azure/activity.js";
import { assertAzureAuthenticated, azureAuthHeaders, type AzureAuth } from "../azure/client.js";
import {
  loadAzureOrgs,
  orgKey,
  readOrgPat,
  registerAzureOrg,
  saveOrgPat,
  setPrimaryAzureOrg,
  unregisterAzureOrg,
} from "../azure/orgs.js";
import {
  azureCookieHeader,
  clearAzureWebSession,
  loadAzureWebSession,
  loginAzureWithBrowser,
  saveAzureWebSession,
} from "../azure/webSession.js";
import { loadProfile } from "../profile/store.js";
import { readHiddenPrompt } from "../security/hiddenInput.js";
import { validateOrganizationUrl } from "../security/orgUrl.js";
import { readAzurePat } from "../security/secrets.js";
import { resolveRiporSecretStore } from "../ripor/http/session.js";
import { argvHelpers, todayLocalYmd } from "./riporHttp.js";

type Argv = ReturnType<typeof argvHelpers>;

/**
 * Organización: --org > principal registrada > perfil Linky > sesión web legada.
 * Credencial: PAT de esa org → PAT global → sesión web de esa org.
 */
export async function resolveAzureAccess(opts: { org?: string; dataDir?: string }): Promise<{
  organizationUrl: string;
  auth: Pick<AzureAuth, "pat" | "cookie">;
  method: "pat" | "web";
}> {
  const store = await resolveRiporSecretStore();
  const reg = await loadAzureOrgs(opts.dataDir);
  const profile = await loadProfile(opts.dataDir);
  const legacyWeb = opts.org || reg.primary || profile ? null : await loadAzureWebSession(store);
  const raw = opts.org ?? reg.primary ?? profile?.azure.organizationUrl ?? legacyWeb?.organizationUrl;
  if (!raw) throw new Error("Falta organización Azure: azure connect --org https://dev.azure.com/<org> --primary (o azure login).");
  const organizationUrl = validateOrganizationUrl(raw).organizationUrl;

  const orgPat = await readOrgPat(store, organizationUrl);
  if (orgPat) return { organizationUrl, auth: { pat: orgPat }, method: "pat" };
  const web = await loadAzureWebSession(store, organizationUrl);
  const globalPat = await readAzurePat({ dataDir: opts.dataDir }).catch(() => null);
  // El PAT global solo se usa si la org no tiene credencial propia (un PAT suele valer para una sola org).
  if (globalPat && !web) return { organizationUrl, auth: { pat: globalPat }, method: "pat" };
  if (web) return { organizationUrl, auth: { cookie: azureCookieHeader({ ...web, organizationUrl }) }, method: "web" };
  throw new Error(`Sin acceso a ${organizationUrl}: azure connect --org ${organizationUrl} (PAT) o azure login --org ${organizationUrl}.`);
}

export async function whoAmI(organizationUrl: string, auth: Pick<AzureAuth, "pat" | "cookie">): Promise<string> {
  const res = await fetch(`${organizationUrl}/_apis/connectionData`, {
    headers: { ...azureAuthHeaders(auth), accept: "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  assertAzureAuthenticated(res);
  if (!res.ok) throw new Error(`connectionData HTTP ${res.status}`);
  const data = (await res.json()) as { authenticatedUser?: { providerDisplayName?: string; descriptor?: string } };
  if (!data.authenticatedUser || /anonymous/i.test(data.authenticatedUser.descriptor ?? "")) {
    throw new Error("Credencial no válida para esta organización.");
  }
  return data.authenticatedUser.providerDisplayName ?? "";
}

function print(obj: unknown) {
  console.log(JSON.stringify(obj, null, 2));
}

export async function runAzureCommand(sub: string | undefined, a: Argv, dataDir?: string): Promise<void> {
  const store = await resolveRiporSecretStore();
  const orgArg = a.arg("--org");

  if (sub === "connect") {
    if (!orgArg) throw new Error("azure connect --org https://dev.azure.com/<org> [--primary] [--label <nombre>]");
    const organizationUrl = validateOrganizationUrl(orgArg).organizationUrl;
    // PAT: entrada oculta; en entornos sin TTY, variable explícita LINKY_AZURE_PAT_INPUT (no se persiste en disco).
    const fromEnv = process.env.LINKY_AZURE_PAT_INPUT?.trim();
    delete process.env.LINKY_AZURE_PAT_INPUT;
    const pat = fromEnv || (await readHiddenPrompt(`PAT para ${organizationUrl} (no se mostrará): `));
    const user = await whoAmI(organizationUrl, { pat });
    await saveOrgPat(store, organizationUrl, pat);
    const reg = await registerAzureOrg(
      { organizationUrl, auth: "pat", label: a.arg("--label"), expiresOn: a.arg("--expires") },
      { primary: a.has("--primary"), dataDir },
    );
    // Vencimiento: si no se indicó, leerlo del correo que Azure envía al crear el token (sin preguntar).
    let vence = a.arg("--expires");
    if (!vence) {
      try {
        const { applyPatExpiriesFromMail } = await import("./patMailCmd.js");
        vence = (await applyPatExpiriesFromMail(dataDir, organizationUrl)).actualizados[0]?.vence;
      } catch {
        vence = undefined; // sin sesión de Google o sin correo: se detecta al fallar el token
      }
    }
    print({ ok: true, organizationUrl, user, primary: reg.primary, vence: vence ?? "(se detectará por correo o al fallar el token)", backend: store.backend });
    return;
  }

  if (sub === "login") {
    const session = await loginAzureWithBrowser({ organizationUrl: orgArg, channel: a.arg("--channel") });
    await saveAzureWebSession(session, store);
    const reg = await registerAzureOrg(
      { organizationUrl: session.organizationUrl, auth: "web", label: a.arg("--label") },
      { primary: a.has("--primary"), dataDir },
    );
    print({ ok: true, organizationUrl: session.organizationUrl, user: session.userDisplayName, primary: reg.primary });
    return;
  }

  if (sub === "expires") {
    if (a.has("--from-mail")) {
      const { applyPatExpiriesFromMail } = await import("./patMailCmd.js");
      print(await applyPatExpiriesFromMail(dataDir, orgArg));
      return;
    }
    const date = a.arg("--date");
    if (!orgArg || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("azure expires --org https://dev.azure.com/<org> --date YYYY-MM-DD");
    const reg = await loadAzureOrgs(dataDir);
    const entry = reg.orgs.find((o) => orgKey(o.organizationUrl) === orgKey(orgArg));
    if (!entry) throw new Error(`Organización no conectada: ${orgArg}`);
    const next = await registerAzureOrg({ ...entry, expiresOn: date }, { primary: reg.primary === entry.organizationUrl, dataDir });
    print({ ok: true, orgs: next.orgs.map((o) => ({ organizacion: o.organizationUrl, vence: o.expiresOn ?? "(sin dato)" })) });
    return;
  }

  if (sub === "use") {
    if (!orgArg) throw new Error("azure use --org https://dev.azure.com/<org>");
    print(await setPrimaryAzureOrg(orgArg, dataDir));
    return;
  }

  if (sub === "orgs" || sub === "session") {
    const reg = await loadAzureOrgs(dataDir);
    const rows = [];
    for (const o of reg.orgs) {
      let status: string;
      try {
        const access = await resolveAzureAccess({ org: o.organizationUrl, dataDir });
        status = `${access.method}: ${await whoAmI(access.organizationUrl, access.auth)}`;
      } catch (e) {
        status = `sin acceso (${(e as Error).message.split(".")[0]})`;
      }
      rows.push({ ...o, primary: reg.primary === o.organizationUrl, status });
    }
    print({ primary: reg.primary ?? null, orgs: rows });
    return;
  }

  if (sub === "logout") {
    await clearAzureWebSession(store, orgArg);
    if (orgArg && store.delete) await store.delete("linky-azure-devops", `pat:${orgKey(orgArg)}`);
    // Sin credenciales la organización ya no sirve: se quita del registro para que no aparezca como error.
    const reg = orgArg ? await unregisterAzureOrg(orgArg, dataDir) : null;
    print({ ok: true, primary: reg?.primary ?? null, message: `Credenciales locales eliminadas${orgArg ? ` para ${orgArg}` : " (sesión web)"}.` });
    return;
  }

  if (sub === "ceco") {
    const topic = a.arg("--topic");
    if (!topic) throw new Error('azure ceco --topic "<tema de la HU, p. ej. PQRD>"');
    const { projectCodesForTopic } = await import("../azure/hus.js");
    const access = await resolveAzureAccess({ org: orgArg, dataDir });
    const codigos = await projectCodesForTopic({ organizationUrl: access.organizationUrl, auth: access.auth, topic });
    print({
      tema: topic,
      codigos: codigos.map((c) => ({ codigo: c.codigo, cantidad: c.hus.length, ejemplos: c.hus.slice(0, 4) })),
      nota: codigos.length
        ? "Código usado en HU previas del tema. Confirmarlo con la persona: depende del proyecto y de su cuenta (p. ej. 3T vs Linktic)."
        : "Sin HU previas del tema: preguntar a la persona el código del proyecto (CECO); no asumir.",
    });
    return;
  }

  if (sub === "fields") {
    // Cada campo que el equipo llena en ese tipo, leído de items reales de referencia (no se copian valores).
    const { fieldUsage } = await import("../azure/fieldUsage.js");
    const { createHttpAzureClient } = await import("../azure/client.js");
    const access = await resolveAzureAccess({ org: orgArg, dataDir });
    const headers = { ...azureAuthHeaders(access.auth), accept: "application/json" };
    const getItem = async (id: number) => {
      const res = await fetch(`${access.organizationUrl}/_apis/wit/workitems/${id}?$expand=relations&api-version=7.1`, {
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
      });
      assertAzureAuthenticated(res);
      if (!res.ok) throw new Error(`Work item ${id}: HTTP ${res.status}`);
      return (await res.json()) as import("../azure/client.js").WorkItem;
    };
    const like = (a.arg("--like") ?? "").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0);
    const parentId = Number(a.arg("--parent"));
    let refs = await Promise.all(like.map(getItem));
    if (Number.isInteger(parentId) && parentId > 0) {
      const parent = await getItem(parentId);
      const kids = (parent.relations ?? [])
        .filter((r) => r.rel === "System.LinkTypes.Hierarchy-Forward")
        .map((r) => Number(r.url.split("/").pop()))
        .sort((x, y) => y - x)
        .slice(0, 8);
      refs = refs.concat(await Promise.all(kids.map(getItem)));
    }
    const type = a.arg("--type") ?? String(refs[0]?.fields["System.WorkItemType"] ?? "");
    if (!type) throw new Error('azure fields --type "Task|User Story" [--parent <HU>] [--like <id,id>]');
    refs = refs.filter((r) => r.fields["System.WorkItemType"] === type);
    const project = String(refs[0]?.fields["System.TeamProject"] ?? (await loadProfile(dataDir))?.azure.project ?? "");
    if (!project) throw new Error("Indica --like <id> de un item del proyecto o configura el proyecto en onboarding.");
    const client = createHttpAzureClient({ organizationUrl: access.organizationUrl, project, ...access.auth });
    const usage = fieldUsage(await client.getProcessMeta(type), refs);
    print({
      tipo: type,
      referencias: refs.map((r) => ({ id: r.id, titulo: r.fields["System.Title"] })),
      campos: usage,
      nota: refs.length
        ? "Campos que el equipo llena en este tipo (lleno/total en las referencias). Al crear o refinar, considera cada uno: propón el valor desde el trabajo real o pregúntalo a la persona. Los ejemplos muestran el formato; no se copian."
        : "Sin referencias: solo se muestran los obligatorios. Usa --parent <HU> o --like <id> de items parecidos del equipo.",
    });
    return;
  }

  if (sub === "style") {
    const { loadAzureStyle, saveItemStyle } = await import("../azure/style.js");
    const kind = a.arg("--kind");
    const fields = { title: a.arg("--title"), description: a.arg("--description")?.replace(/\\n/g, "\n"), example: a.arg("--example"), mention: a.arg("--mention") };
    if (kind !== undefined || Object.values(fields).some((v) => v !== undefined)) {
      if (kind !== "hu" && kind !== "task") throw new Error('azure style --kind hu|task --title "<formato>" --description "<formato>" --example "<ejemplo aprobado>" [--mention "<responsable>"]');
      print({ ok: true, style: await saveItemStyle(kind, fields, dataDir) });
      return;
    }
    const style = await loadAzureStyle(dataDir);
    print({
      style,
      nota:
        style.hu || style.task
          ? "Estilo aprobado por la persona: úsalo al redactar HU/Tasks."
          : "Sin estilo aprobado: antes de crear la primera HU/Task, propón el formato (de sus HU/Tasks anteriores o las plantillas del skill), muéstraselo y guárdalo con su aprobación.",
    });
    return;
  }

  if (sub === "hus") {
    const { candidateParentHus } = await import("../azure/hus.js");
    const access = await resolveAzureAccess({ org: orgArg, dataDir });
    const hus = await candidateParentHus({ organizationUrl: access.organizationUrl, auth: access.auth, sinceDays: Number(a.arg("--days") ?? 45) });
    print({
      organizacion: access.organizationUrl,
      hus,
      nota: "Padres válidos para colgar Tasks. Si la persona no crea HU (las crea el scrum), elegir una de estas; nunca crear HU.",
    });
    return;
  }

  if (sub === "task") {
    const { runAzureTask } = await import("./taskCmd.js");
    await runAzureTask(process.argv[4], a, dataDir);
    return;
  }

  if (sub === "hours") {
    const { runAzureHours } = await import("./hoursCmd.js");
    await runAzureHours(a, dataDir);
    return;
  }

  if (sub === "delete") {
    const id = Number(a.arg("--id"));
    if (!Number.isInteger(id) || id <= 0) throw new Error("azure delete --id <workItemId> [--org …] [--approve]");
    const access = await resolveAzureAccess({ org: orgArg, dataDir });
    const headers = { ...azureAuthHeaders(access.auth), accept: "application/json" };
    const url = `${access.organizationUrl}/_apis/wit/workitems/${id}?api-version=7.1`;
    const get = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(30_000) });
    assertAzureAuthenticated(get);
    if (!get.ok) throw new Error(`Work item ${id}: HTTP ${get.status}`);
    const f = ((await get.json()) as { fields: Record<string, unknown> }).fields;
    const target = { id, type: f["System.WorkItemType"], title: f["System.Title"], state: f["System.State"], project: f["System.TeamProject"] };
    if (!a.has("--approve")) {
      print({ preview: target, note: "Se moverá a la papelera de reciclaje de Azure (recuperable). Repite con --approve tras confirmar con el usuario." });
      return;
    }
    const del = await fetch(url, { method: "DELETE", headers, redirect: "manual", signal: AbortSignal.timeout(30_000) });
    assertAzureAuthenticated(del);
    if (!del.ok) throw new Error(`Eliminar ${id}: HTTP ${del.status} ${(await del.text()).slice(0, 200)}`);
    const check = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(30_000) });
    print({ ok: check.status === 404, deleted: target, verify: `GET → HTTP ${check.status}`, recycleBin: true });
    if (check.status !== 404) process.exitCode = 1;
    return;
  }

  if (sub === "activity") {
    const dateYmd = a.arg("--date") ?? todayLocalYmd();
    const reg = await loadAzureOrgs(dataDir);
    const targets = a.has("--all") ? reg.orgs.map((o) => o.organizationUrl) : [orgArg];
    const reports: Array<DayActivityReport & { organizationUrl: string; method: string }> = [];
    const errors: Array<{ organizationUrl?: string; error: string }> = [];
    for (const org of targets) {
      try {
        const access = await resolveAzureAccess({ org, dataDir });
        const r = await readDayActivity({ organizationUrl: access.organizationUrl, auth: access.auth, dateYmd });
        reports.push({ organizationUrl: access.organizationUrl, method: access.method, ...r });
      } catch (e) {
        errors.push({ organizationUrl: org, error: (e as Error).message });
      }
    }
    print(a.has("--all") ? { dateYmd, reports, errors } : reports[0] ?? { errors });
    if (!reports.length) process.exitCode = 1;
    return;
  }

  console.log(`linky azure <connect|login|orgs|use|expires|logout|activity|hus|ceco|fields|style|task|hours|delete>
  connect --org https://dev.azure.com/<org> [--primary]   PAT (preferido), entrada oculta
  login   [--org …] [--primary]                           sesión web (navegador visible, una vez)
  orgs                                                    organizaciones conectadas y cuál es la principal
  use     --org …                                         cambiar la principal
  activity [--date YYYY-MM-DD] [--org … | --all]          lo que hiciste ese día
  hus     [--org …] [--days 45]                         HU abiertas donde colgar Tasks (no se crean HU)
  ceco    --topic "<tema>"                              código de proyecto usado en HU previas del tema (validar antes de proponer)
  fields  --type "Task|User Story" [--parent <HU>] [--like <id,id>]  cada campo que el equipo llena (antes de crear/refinar)
  style   [--kind hu|task --title … --description … --example … --mention …]  estilo de HU/Tasks aprobado por la persona
  task    preview --parent <HU> … | --id <Task> …           Task nueva, o estado/horas/evidencias de una Task (preview)
          apply --approve --snapshot <hash>               escribe lo aprobado (azure task muestra todas las opciones)
  hours   [--date …] [--set id=h,…] [--meetings-task <id>]  propuesta de horas reales por Task (preview)
          --apply --approve --snapshot <hash>             registra las horas aprobadas
  delete  --id <n> [--org …] [--approve]                  a la papelera de Azure (preview sin --approve)`);
  if (sub) process.exitCode = 1;
}
