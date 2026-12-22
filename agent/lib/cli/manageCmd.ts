/**
 * Mirar y gestionar Azure completo (ver azure/explore.ts y azure/manage.ts):
 *   azure projects                        proyectos de todas las organizaciones conectadas, con lo de la persona en cada uno
 *   azure find | item | board | code      lecturas, acotadas a lo que el rol puede ver
 *   azure manage preview|apply            crear, clonar, cambiar, mover y cerrar HU, Tasks y sprints, con aprobación
 * --mock usa el doble HTTP en memoria (nunca llama a Azure).
 */
import path from "node:path";
import { resolveAzureAccess } from "../azure/access.js";
import { defaultProject, findItems, itemDetail, orgProjects, personCode, projectsOfRepo, resolveProjectName, sprintBoard, type ProjectRow, type Row } from "../azure/explore.js";
import { createAzureReader } from "../azure/http.js";
import { loadAzureOrgs, orgKey } from "../azure/orgs.js";
import { DEMO_ORG, DEMO_PROJECT, mockAzure } from "../azure/fakeHttp.js";
import { previewManage, type Action, type ManagePreview } from "../azure/manage.js";
import { applyManage } from "../azure/manageApply.js";
import { writeScope } from "../azure/scope.js";
import { todayYmd } from "../planning/dates.js";
import { profileOrNull } from "../profile/auto.js";
import { loadRiporProfile } from "../ripor/profileStore.js";
import { linkyDataDir } from "../security/paths.js";
import { safeErrorText } from "../security/redact.js";
import { MissingFileError, readJsonFile, writePrivateJson } from "../storage/jsonFile.js";
import type { Argv } from "./args.js";
import { LinkyError, printJson, printUsage } from "./output.js";

const MANAGE_USAGE = `linky azure manage <preview|apply>
  preview --actions '<JSON>' [--project …] [--org …]   propuesta: una lista de acciones sobre HU, Tasks y sprints
  apply   --approve --snapshot <hash> [--preview archivo]   escribe lo que la persona aprobó
  acciones: crear_hu, crear_task, clonar, cambiar, mover_pendientes, crear_sprint, cambiar_sprint, borrar_sprint
  ejemplo: --actions '[{"accion":"clonar","ids":[4100],"sprint":"siguiente","con_tasks":true}]'`;

type Access = { organizationUrl: string; auth: { pat?: string; cookie?: string }; fetchImpl?: typeof fetch; mock: boolean };

export async function access(a: Argv, org: string | undefined, dataDir?: string): Promise<Access> {
  if (a.has("--mock") || process.env.LINKY_AZURE_MODE === "mock") return { organizationUrl: DEMO_ORG, auth: { pat: "doble-de-pruebas" }, fetchImpl: mockAzure().fetch, mock: true };
  const r = await resolveAzureAccess({ org, dataDir });
  return { organizationUrl: r.organizationUrl, auth: r.auth, mock: false };
}

function int(a: Argv, flag: string): number | undefined {
  const v = a.arg(flag);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new LinkyError(`${flag} va como número entero.`);
  return n;
}

/** Una organización que no responde no esconde las demás: se dice cuál y por qué. */
export async function runAzureProjects(a: Argv, dataDir?: string): Promise<void> {
  const reg = await loadAzureOrgs(dataDir);
  const asked = a.arg("--org");
  const primary = (await access(a, undefined, dataDir).catch(() => null))?.organizationUrl ?? reg.primary;
  const orgs = asked ? [asked] : [...new Map([...(primary ? [primary] : []), ...reg.orgs.map((o) => o.organizationUrl)].map((o) => [orgKey(o), o])).values()];
  if (!orgs.length) throw new LinkyError("Sin organizaciones de Azure conectadas.", "npm run linky -- azure connect --org https://dev.azure.com/<org> --primary");
  const profile = await profileOrNull(dataDir, { mock: a.has("--mock") });
  const own = (org: string, p: string) => Boolean(primary) && orgKey(org) === orgKey(primary!) && p === (a.has("--mock") || process.env.LINKY_AZURE_MODE === "mock" ? DEMO_PROJECT : profile?.azure.project);
  const proyectos: Array<ProjectRow & { org: string; organizacion: string; principal: boolean; propio: boolean }> = [];
  const pendientes: Array<Row & { org: string }> = [];
  const errores: Array<{ organizacion: string; error: string }> = [];
  await Promise.all(
    orgs.map(async (org) => {
      try {
        const acc = await access(a, org, dataDir);
        const r = await orgProjects({ ...acc, todayYmd: todayYmd() });
        const name = new URL(acc.organizationUrl).pathname.replace(/^\/|\/$/g, "") || new URL(acc.organizationUrl).hostname.split(".")[0];
        proyectos.push(...r.proyectos.map((p) => ({ org: acc.organizationUrl, organizacion: name, principal: Boolean(primary) && orgKey(acc.organizationUrl) === orgKey(primary!), propio: own(acc.organizationUrl, p.proyecto), ...p })));
        pendientes.push(...r.pendientes.map((x) => ({ org: acc.organizationUrl, ...x })));
      } catch (e) {
        errores.push({ organizacion: new URL(org).pathname.replace(/^\/|\/$/g, "") || org, error: safeErrorText(e) });
      }
    }),
  );
  if (!proyectos.length && errores.length) throw new LinkyError(errores.map((e) => `${e.organizacion}: ${e.error}`).join(" | "), "npm run linky -- azure orgs");
  proyectos.sort((x, y) => Number(y.propio) - Number(x.propio) || Number(y.principal) - Number(x.principal) || x.organizacion.localeCompare(y.organizacion));
  printJson({ proyectos, pendientes, errores });
}

/**
 * Lecturas, de todo lo que el token puede leer. El proyecto por defecto es el del perfil (salvo que se pida otra
 * organización) y, si aún no se sabe, el de los items más recientes de la persona.
 */
export async function runAzureRead(sub: "find" | "item" | "board" | "code", a: Argv, dataDir?: string): Promise<void> {
  const acc = await access(a, a.arg("--org"), dataDir);
  const profile = await profileOrNull(dataDir, { mock: a.has("--mock") });
  // El proyecto puede llegar por parte de su nombre («004», «sgdea»); con solo el repo, se busca dónde está.
  const asked = a.arg("--project");
  const repo = sub === "code" ? a.arg("--repo") : undefined;
  const repoProjects = !asked && repo && !acc.mock ? await projectsOfRepo(acc, repo) : undefined;
  const project = asked && !acc.mock ? await resolveProjectName(acc, asked) : (asked ?? repoProjects?.[0] ?? (acc.mock ? DEMO_PROJECT : a.arg("--org") ? undefined : profile?.azure.project));
  const scope = writeScope();
  const base = { ...acc, scope, todayYmd: todayYmd() };
  if (sub === "item") {
    const id = int(a, "--id");
    if (!id) throw new LinkyError("Indica el item: azure item --id <n>.");
    printJson(await itemDetail({ ...base, id }));
    return;
  }
  if (sub === "find") {
    printJson(
      await findItems({
        ...base,
        // Buscar por HU o en todos los proyectos no se acota al del perfil.
        project: a.has("--all-projects") ? undefined : project,
        tipo: a.arg("--type"),
        estado: a.arg("--state"),
        persona: a.arg("--person"),
        sprint: a.arg("--sprint"),
        etiqueta: a.arg("--tag"),
        texto: a.arg("--text"),
        hu: int(a, "--hu"),
        dias: int(a, "--days"),
        sin_asignar: a.has("--unassigned"),
        equipo: a.has("--team"),
        ids: a.arg("--ids")?.split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0),
        limite: int(a, "--limit"),
      }),
    );
    return;
  }
  const where = project ?? (acc.mock ? DEMO_PROJECT : await defaultProject(createAzureReader(acc)));
  if (sub === "board") {
    printJson(await sprintBoard({ ...base, project: where, sprint: a.arg("--sprint"), persona: a.arg("--person"), etiqueta: a.arg("--tag"), equipo: a.has("--team") }));
    return;
  }
  printJson(await personCode({ ...base, projects: repoProjects ?? [where], persona: a.arg("--person"), dias: Math.min(int(a, "--days") ?? 14, 120), estado: a.has("--all") ? "todos" : undefined, repo }));
}

export async function runAzureManage(sub: string | undefined, a: Argv, dataDir?: string): Promise<void> {
  const file = a.arg("--preview") ?? a.arg("--out") ?? path.join(linkyDataDir(dataDir), "last-manage-preview.json");
  if (sub === "preview") {
    let actions: unknown;
    try {
      actions = JSON.parse(a.arg("--actions") ?? "");
    } catch {
      throw new LinkyError("--actions debe ser una lista JSON de acciones.", "npm run linky -- azure manage");
    }
    if (!Array.isArray(actions)) actions = [actions];
    const acc = await access(a, a.arg("--org"), dataDir);
    const profile = await profileOrNull(dataDir, { mock: a.has("--mock") });
    const preview = await previewManage(actions as Action[], {
      organizationUrl: acc.organizationUrl,
      auth: acc.auth,
      fetchImpl: acc.fetchImpl,
      // Sin proyecto pedido ni en el perfil: el de sus items más recientes (si no se sabe, lo pide la acción que lo necesite).
      project: a.arg("--project") ?? (acc.mock ? DEMO_PROJECT : ((a.arg("--org") ? undefined : profile?.azure.project) ?? (await defaultProject(createAzureReader(acc)).catch(() => undefined)))),
      scope: writeScope(),
      profile,
      todayYmd: todayYmd(),
      extraHolidays: (await loadRiporProfile(dataDir))?.extraHolidays,
    });
    await writePrivateJson(file, preview);
    printJson({
      snapshotHash: preview.snapshotHash,
      mostrarAlUsuario: preview.mostrarAlUsuario,
      avisos: preview.avisos,
      blockers: preview.blockers,
      ...(preview.sinPersona ? { sinPersona: preview.sinPersona } : {}),
      archivo: file,
      siguiente: preview.blockers.length
        ? "Resolver los bloqueos (preguntar a la persona lo que falte) y repetir el preview."
        : preview.steps.length
          ? `Mostrar a la persona y, solo con su sí: npm run linky -- azure manage apply --approve --snapshot ${preview.snapshotHash}`
          : "Nada que aplicar.",
    });
    if (preview.blockers.length) process.exitCode = 1;
    return;
  }
  if (sub === "apply") {
    if (!a.has("--approve")) throw new LinkyError("azure manage apply requiere --approve (aprobación explícita de la persona).");
    let preview: ManagePreview;
    try {
      preview = await readJsonFile<ManagePreview>(file);
    } catch (e) {
      if (e instanceof MissingFileError) throw new LinkyError("No hay una propuesta guardada: ejecuta primero azure manage preview.");
      throw e;
    }
    const acc = await access(a, preview.organizationUrl, dataDir);
    if (acc.organizationUrl !== preview.organizationUrl) throw new LinkyError("La organización del preview no coincide con la credencial.");
    const r = await applyManage(preview, { approved: true, snapshot: a.arg("--snapshot") }, { auth: acc.auth, scope: writeScope(), fetchImpl: acc.fetchImpl, dataDir });
    // Azure ya no le deja crear HU ahí: «Puedo crear HU» se quita (en la web lo quita el servidor al leer esta salida).
    if (r.permisoHuRetirado) await (await import("../azure/huPermission.js")).revokeHu({ organizationUrl: r.permisoHuRetirado.organizacion, project: r.permisoHuRetirado.proyecto }, dataDir);
    printJson(r);
    if (!r.ok) process.exitCode = 1;
    return;
  }
  printUsage(MANAGE_USAGE, sub);
}
