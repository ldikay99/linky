/**
 * Comandos Azure de conexión y lectura, multi-organización:
 * connect (PAT por org) | login (sesión web) | orgs | use | session | logout | activity.
 */
import { resolveAzureAccess } from "../azure/access.js";
import { readDayActivity, type DayActivityReport } from "../azure/activity.js";
import { defaultProject } from "../azure/explore.js";
import { createAzureReader, type AzureCredentials } from "../azure/http.js";
import { AzureSessionExpiredError, type WorkItem } from "../azure/client.js";
import {
  deleteOrgPat,
  loadAzureOrgs,
  orgKey,
  readOrgPat,
  registerAzureOrg,
  saveOrgPat,
  setPrimaryAzureOrg,
  unregisterAzureOrg,
} from "../azure/orgs.js";
import { clearAzureWebSession, loginAzureWithBrowser, saveAzureWebSession } from "../azure/webSession.js";
import { profileOrNull, profileView } from "../profile/auto.js";
import { readHiddenPrompt } from "../security/hiddenInput.js";
import { errorLine, safeErrorText } from "../security/redact.js";
import { validateOrganizationUrl } from "../security/orgUrl.js";
import { LINKY_SECRET_ACCOUNT, LINKY_SECRET_SERVICE } from "../security/secrets.js";
import { resolveRiporSecretStore } from "../ripor/http/session.js";
import { dateArg, type Argv } from "./args.js";
import { LinkyError, printJson, printUsage } from "./output.js";

/** Organización (--org > principal > perfil) y su credencial: ver azure/access.ts. */
export { resolveAzureAccess };

export async function whoAmI(organizationUrl: string, auth: AzureCredentials): Promise<string> {
  const data = await createAzureReader({ organizationUrl, auth }).connectionData(1);
  if (!data.authenticatedUser || /anonymous/i.test(data.authenticatedUser.descriptor ?? "")) {
    throw new Error("Credencial no válida para esta organización.");
  }
  return data.authenticatedUser.providerDisplayName ?? "";
}

/** El token entra, pero con permisos recortados Linky no puede leer los proyectos: se dice al conectarlo, no después. */
async function assertCanRead(organizationUrl: string, auth: AzureCredentials): Promise<void> {
  try {
    await createAzureReader({ organizationUrl, auth }).get("/_apis/projects?$top=1&api-version=7.1", 1);
  } catch (e) {
    if (e instanceof AzureSessionExpiredError || /HTTP 40[13]/.test(String((e as Error).message))) throw new LinkyError("El token es de esta organización, pero no tiene permisos para leer sus proyectos. Créalo con Full access.");
  }
}

export async function runAzureCommand(sub: string | undefined, a: Argv, dataDir?: string): Promise<void> {
  const store = await resolveRiporSecretStore();
  const orgArg = a.arg("--org");

  if (sub === "connect") {
    if (!orgArg) throw new Error("azure connect --org https://dev.azure.com/<org> [--primary] [--label <nombre>] [--expires YYYY-MM-DD | --no-mail] [--no-profile]");
    const organizationUrl = validateOrganizationUrl(orgArg).organizationUrl;
    // PAT: entrada oculta; en entornos sin TTY, variable explícita LINKY_AZURE_PAT_INPUT (no se persiste en disco).
    const fromEnv = process.env.LINKY_AZURE_PAT_INPUT?.trim();
    delete process.env.LINKY_AZURE_PAT_INPUT;
    const pat = fromEnv || (await readHiddenPrompt(`PAT para ${organizationUrl} (no se mostrará): `));
    const user = await whoAmI(organizationUrl, { pat }).catch((e: unknown) => {
      if (e instanceof AzureSessionExpiredError) throw new LinkyError("Azure no aceptó ese token: revisa que esté completo, que no haya vencido y que sea de esta organización.");
      throw e;
    });
    await assertCanRead(organizationUrl, { pat });
    await saveOrgPat(store, organizationUrl, pat);
    const reg = await registerAzureOrg(
      { organizationUrl, auth: "pat", label: a.arg("--label"), expiresOn: a.arg("--expires") },
      { primary: a.has("--primary"), dataDir, newToken: true },
    );
    // Vencimiento: si no se indicó, leerlo del correo que Azure envía al crear el token (sin preguntar). Con --no-mail lo
    // lee después quien llama (la web, con `azure expires --from-mail`, sin hacer esperar a la persona).
    let vence = a.arg("--expires");
    if (!vence && !a.has("--no-mail")) {
      try {
        const { applyPatExpiriesFromMail } = await import("./patMailCmd.js");
        vence = (await applyPatExpiriesFromMail(dataDir, organizationUrl)).actualizados[0]?.vence;
      } catch {
        vence = undefined; // sin sesión de Google o sin correo: se detecta al fallar el token
      }
    }
    // El perfil se arma con lo que el token deja leer. Con --no-profile lo hace después quien llama (la web, con `profile --deduce`).
    const profile = a.has("--no-profile") ? null : await profileOrNull(dataDir, { force: true });
    printJson({ ok: true, organizationUrl, user, primary: reg.primary, ...(profile ? { perfil: profileView(profile) } : {}), vence: vence ?? "(se detectará por correo o al fallar el token)", backend: store.backend });
    return;
  }

  if (sub === "login") {
    const session = await loginAzureWithBrowser({ organizationUrl: orgArg, channel: a.arg("--channel") });
    await saveAzureWebSession(session, store);
    const reg = await registerAzureOrg(
      { organizationUrl: session.organizationUrl, auth: "web", label: a.arg("--label") },
      { primary: a.has("--primary"), dataDir },
    );
    const profile = await profileOrNull(dataDir, { force: true });
    printJson({ ok: true, organizationUrl: session.organizationUrl, user: session.userDisplayName, primary: reg.primary, ...(profile ? { perfil: profileView(profile) } : {}) });
    return;
  }

  if (sub === "expires") {
    if (a.has("--from-mail")) {
      const { applyPatExpiriesFromMail } = await import("./patMailCmd.js");
      printJson(await applyPatExpiriesFromMail(dataDir, orgArg));
      return;
    }
    const date = a.arg("--date");
    if (!orgArg || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("azure expires --org https://dev.azure.com/<org> --date YYYY-MM-DD");
    const reg = await loadAzureOrgs(dataDir);
    const entry = reg.orgs.find((o) => orgKey(o.organizationUrl) === orgKey(orgArg));
    if (!entry) throw new Error(`Organización no conectada: ${orgArg}`);
    const next = await registerAzureOrg({ ...entry, expiresOn: date }, { primary: reg.primary === entry.organizationUrl, dataDir });
    printJson({ ok: true, orgs: next.orgs.map((o) => ({ organizacion: o.organizationUrl, vence: o.expiresOn ?? "(sin dato)" })) });
    return;
  }

  if (sub === "use") {
    if (!orgArg) throw new Error("azure use --org https://dev.azure.com/<org>");
    printJson(await setPrimaryAzureOrg(orgArg, dataDir));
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
        status = `sin acceso (${errorLine(e).split(".")[0]})`;
      }
      rows.push({ ...o, primary: reg.primary === o.organizationUrl, status });
    }
    printJson({ primary: reg.primary ?? null, orgs: rows });
    return;
  }

  if (sub === "logout") {
    await clearAzureWebSession(store, orgArg);
    if (orgArg) {
      // Versiones anteriores dejaban otra copia del mismo token, sin organización: desconectar borra las dos.
      const own = await readOrgPat(store, orgArg);
      if (own && (await store.get(LINKY_SECRET_SERVICE, LINKY_SECRET_ACCOUNT)) === own) await store.delete?.(LINKY_SECRET_SERVICE, LINKY_SECRET_ACCOUNT);
      await deleteOrgPat(store, orgArg);
    }
    // Sin credenciales la organización ya no sirve: se quita del registro para que no aparezca como error.
    const reg = orgArg ? await unregisterAzureOrg(orgArg, dataDir) : null;
    printJson({ ok: true, primary: reg?.primary ?? null, mensaje: `Credenciales locales eliminadas${orgArg ? ` para ${orgArg}` : " (sesión web)"}.` });
    return;
  }

  if (sub === "ceco") {
    const topic = a.arg("--topic");
    if (!topic) throw new Error('azure ceco --topic "<tema de la HU, p. ej. PQRD>"');
    const { projectCodesForTopic } = await import("../azure/cecoHus.js");
    const access = await resolveAzureAccess({ org: orgArg, dataDir });
    const profile = await profileOrNull(dataDir);
    const r = await projectCodesForTopic({
      organizationUrl: access.organizationUrl,
      auth: access.auth,
      topic,
      project: a.arg("--project") ?? profile?.azure.project,
      interno: a.has("--internal"),
    });
    printJson({
      tema: topic,
      proyecto: r.proyecto ?? null,
      codigoArea: r.codigoArea ?? null,
      propuesta: r.propuesta,
      codigos: r.codigos.map((c) => ({ codigo: c.codigo, cantidad: c.hus.length, ejemplos: c.hus.slice(0, 4) })),
      malformadas: r.malformadas,
      avisos: r.avisos,
      nota: "Título de HU: HU_<consecutivo>_<TIPO>_<CECO>_<NOMBRE> con UN solo código. Producto propio del área (Linky, Vera): el CECO es el del proyecto de Azure; el de cliente (005, 006…) solo si la HU es para ese cliente. Confirmarlo con la persona antes de proponer la HU.",
    });
    return;
  }

  if (sub === "fields") {
    // Cada campo que el equipo llena en ese tipo, leído de items reales de referencia (no se copian valores).
    const { fieldUsage } = await import("../azure/fieldUsage.js");
    const { childWorkItemIds, createHttpAzureClient } = await import("../azure/client.js");
    const access = await resolveAzureAccess({ org: orgArg, dataDir });
    const az = createAzureReader(access);
    const getItem = (id: number) => az.get<WorkItem>(`/_apis/wit/workitems/${id}?$expand=relations&api-version=7.1`);
    const like = (a.arg("--like") ?? "").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0);
    const parentId = Number(a.arg("--parent"));
    let refs = await Promise.all(like.map(getItem));
    if (Number.isInteger(parentId) && parentId > 0) {
      const parent = await getItem(parentId);
      refs = refs.concat(await Promise.all(childWorkItemIds(parent).slice(0, 8).map(getItem)));
    }
    const type = a.arg("--type") ?? String(refs[0]?.fields["System.WorkItemType"] ?? "");
    if (!type) throw new Error('azure fields --type "Task|User Story" [--parent <HU>] [--like <id,id>]');
    refs = refs.filter((r) => r.fields["System.WorkItemType"] === type);
    // Sin referencias ni perfil: el proyecto de sus items más recientes.
    const project = String(refs[0]?.fields["System.TeamProject"] ?? (await profileOrNull(dataDir))?.azure.project ?? (await defaultProject(az)));
    const client = createHttpAzureClient({ organizationUrl: access.organizationUrl, project, ...access.auth });
    const usage = fieldUsage(await client.getProcessMeta(type), refs);
    printJson({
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
      printJson({ ok: true, style: await saveItemStyle(kind, fields, dataDir) });
      return;
    }
    const style = await loadAzureStyle(dataDir);
    printJson({
      style,
      nota:
        style.hu || style.task
          ? "Estilo aprobado por la persona: úsalo al redactar HU/Tasks."
          : "Sin estilo aprobado: antes de crear la primera HU/Task, propón el formato (de sus HU/Tasks anteriores o las plantillas del skill), muéstraselo y guárdalo con su aprobación.",
    });
    return;
  }

  if (sub === "hu-permission") {
    const { runHuPermission } = await import("./huPermissionCmd.js");
    await runHuPermission(a, dataDir);
    return;
  }

  if (sub === "team") {
    const { tagsToRead, whoTags } = await import("../azure/team.js");
    const { writeScope } = await import("../azure/scope.js");
    const scope = writeScope();
    const access = await resolveAzureAccess({ org: orgArg, dataDir });
    const { createAzureReader } = await import("../azure/http.js");
    const u = a.arg("--tag") || !scope || scope.teamTag ? null : (await createAzureReader({ organizationUrl: access.organizationUrl, auth: access.auth }).connectionData().catch(() => null))?.authenticatedUser;
    const tags = tagsToRead(scope, a.arg("--tag"), u ? { id: u.id, displayName: u.providerDisplayName, uniqueName: u.properties?.Account?.$value } : null);
    printJson({
      organizacion: access.organizationUrl,
      etiquetas: await whoTags({ organizationUrl: access.organizationUrl, auth: access.auth, tags, team: scope?.role === "lider" ? scope.team : undefined, all: a.has("--all") }),
      nota: "Quién lleva la etiqueta de cada líder en sus HU y Tasks, por persona. Solo lectura.",
    });
    return;
  }

  if (sub === "hus") {
    const { candidateParentHus } = await import("../azure/hus.js");
    const access = await resolveAzureAccess({ org: orgArg, dataDir });
    const days = Number(a.arg("--days") ?? 45);
    if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error(`--days inválido: ${a.arg("--days")} (entero entre 1 y 365).`);
    const hus = await candidateParentHus({ organizationUrl: access.organizationUrl, auth: access.auth, sinceDays: days });
    printJson({
      organizacion: access.organizationUrl,
      hus,
      nota: "Padres válidos para colgar Tasks. Si la persona no crea HU (las crea el líder), elegir una de estas; nunca crear HU.",
    });
    return;
  }

  if (sub === "projects") {
    const { runAzureProjects } = await import("./manageCmd.js");
    await runAzureProjects(a, dataDir);
    return;
  }

  if (sub === "find" || sub === "item" || sub === "board" || sub === "code") {
    const { runAzureRead } = await import("./manageCmd.js");
    await runAzureRead(sub, a, dataDir);
    return;
  }

  if (sub === "manage") {
    const { runAzureManage } = await import("./manageCmd.js");
    await runAzureManage(process.argv[4], a, dataDir);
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
    const { assertWorkItemId, previewRecycle, recycleWorkItem } = await import("../azure/recycle.js");
    const id = assertWorkItemId(a.arg("--id"));
    // Con --approve, la huella se exige antes de leer credenciales.
    if (a.has("--approve") && !a.arg("--snapshot")) throw new LinkyError("Borrar requiere --snapshot con la huella del preview que la persona confirmó.", `npm run linky -- azure delete --id ${id}`);
    const access = await (await import("./manageCmd.js")).access(a, orgArg, dataDir);
    if (!a.has("--approve")) {
      const p = await previewRecycle(access, id);
      printJson({ ...p, siguiente: `Mostrar a la persona y, solo con su sí: npm run linky -- azure delete --id ${id} --approve --snapshot ${p.snapshotHash}` });
      return;
    }
    const result = await recycleWorkItem(access, id, a.arg("--snapshot"));
    printJson(result);
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (sub === "activity") {
    const dateYmd = dateArg(a);
    const reg = await loadAzureOrgs(dataDir);
    const targets = a.has("--all") ? reg.orgs.map((o) => o.organizationUrl) : [orgArg];
    const reports: Array<DayActivityReport & { organizationUrl: string; method: string }> = [];
    const errores: Array<{ organizationUrl?: string; error: string }> = [];
    for (const org of targets) {
      try {
        const access = await resolveAzureAccess({ org, dataDir });
        const r = await readDayActivity({ organizationUrl: access.organizationUrl, auth: access.auth, dateYmd });
        reports.push({ organizationUrl: access.organizationUrl, method: access.method, ...r });
      } catch (e) {
        errores.push({ organizationUrl: org, error: safeErrorText(e) });
      }
    }
    if (!reports.length) {
      printJson({ ok: false, error: errores.map((x) => x.error).join(" | ") || "Sin organizaciones conectadas.", errores, siguiente: "npm run linky -- azure orgs" });
      process.exitCode = 1;
      return;
    }
    printJson(a.has("--all") ? { dateYmd, reports, errores } : reports[0]);
    return;
  }

  printUsage(`linky azure <connect|login|orgs|use|expires|logout|activity|projects|find|item|board|code|manage|hus|hu-permission|team|ceco|fields|style|task|hours|delete>
  connect --org https://dev.azure.com/<org> [--primary]   PAT (preferido), entrada oculta
  login   [--org …] [--primary]                           sesión web (navegador visible, una vez)
  orgs | session                                          organizaciones conectadas y cuál es la principal
  use     --org …                                         cambiar la principal
  expires --org … --date YYYY-MM-DD | --from-mail [--org …]  vencimiento del PAT (del correo de Azure si no se sabe)
  logout  [--org …]                                       borra credenciales locales (con --org, también su PAT y registro)
  activity [--date YYYY-MM-DD] [--org … | --all]          lo que hiciste ese día
  projects [--org …]                                      proyectos de tus organizaciones, con lo tuyo en cada uno
  find    [--text …] [--type hu|task] [--state abiertos|planeado|en_curso|entregado|cerrado|todos] [--person …] [--sprint …]
          [--tag …] [--hu <id>] [--ids 1,2] [--days n] [--unassigned] [--limit 50] [--all-projects]   buscar HU y Tasks (lo tuyo, lo de tu equipo o todo, según tu rol)
  item    --id <n>                                        todo de una HU o Task: campos, Tasks, comentarios, PR y commits
  board   [--sprint …|todos] [--person …] [--project …] [--org …]   tablero del sprint: HU con sus Tasks, carga por persona y los demás sprints
  code    [--person <correo>] [--days 14] [--all] [--repo <nombre>]   PR creados y por revisar, y commits; con --repo, sus ramas
  manage  preview --actions '<JSON>' | apply --approve --snapshot <hash>   crear, clonar, cambiar, mover y cerrar HU, Tasks y sprints
  hus     [--org …] [--days 45]                         HU abiertas donde colgar Tasks (no se crean HU)
  hu-permission [--on|--off|--check] [--project …] [--org …]  «Puedo crear HU» por proyecto: --on lo comprueba en Azure sin crear nada y lo activa
  team    [--org …] [--tag "ETIQUETA"] [--all]           quién etiqueta a un líder: HU y Tasks con su etiqueta, por persona
  ceco    --topic "<tema>" [--internal] [--project …]   CECO a proponer: del área (producto propio) o el de sus HU previas; avisa de títulos malformados
  fields  --type "Task|User Story" [--parent <HU>] [--like <id,id>]  cada campo que el equipo llena (antes de crear/refinar)
  style   [--kind hu|task --title … --description … --example … --mention …]  estilo de HU/Tasks aprobado por la persona
  task    preview --parent <HU> … | --id <Task> …           Task nueva, o estado/horas/evidencias de una Task (preview)
          apply --approve --snapshot <hash>               escribe lo aprobado (azure task muestra todas las opciones)
  hours   [--date …] [--set id=h,…] [--meetings-task <id>]  propuesta de horas reales por Task (preview)
          --apply --approve --snapshot <hash>             registra las horas aprobadas
  delete  --id <n> [--org …] [--approve --snapshot <hash>]  a la papelera de Azure (preview con huella sin --approve)`, sub);
}
