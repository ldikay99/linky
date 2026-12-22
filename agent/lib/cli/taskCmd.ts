/**
 * `azure task`: crear una Task bajo una HU y avanzar su estado, horas y evidencias, siempre con aprobación.
 *   preview --parent <HU> …   propuesta de Task nueva (campos del equipo, estilo aprobado, evidencias)
 *   preview --id <Task> …     cambio de estado / horas / fecha de entrega real / evidencias
 *   apply --approve --snapshot <hash>   escribe lo aprobado (revalida huella, revisión e imágenes)
 *   reconcile                 verifica en Azure una escritura incierta antes de repetir
 *   target --sprint           pone la Target Date (entrega planeada) que falta a las Tasks del sprint actual
 * --mock usa el doble HTTP en memoria (nunca llama a Azure).
 */
import path from "node:path";
import { createFakeAzure, DEMO_ORG } from "../azure/fakeHttp.js";
import { loadAzureStyle } from "../azure/style.js";
import { applyTargetPreview, parseTargetSet, previewTargetFix, type TargetPreview } from "../azure/targetBatch.js";
import { loadRiporProfile } from "../ripor/profileStore.js";
import {
  applyTaskPreview,
  previewTaskCreate,
  previewTaskUpdate,
  reconcileTaskPreview,
  type TaskContext,
  type TaskEvidence,
  type TaskPreview,
} from "../azure/tasks.js";
import { profileOrNull } from "../profile/auto.js";
import { defaultEvidence } from "../profile/store.js";
import { linkyDataDir } from "../security/paths.js";
import { MissingFileError, readJsonFile, writePrivateJson } from "../storage/jsonFile.js";
import { resolveAzureAccess } from "./azureCmd.js";
import { dateArg, type Argv } from "./args.js";
import { LinkyError, printJson, printUsage } from "./output.js";
import { assertYmd, todayYmd } from "../planning/dates.js";

const USAGE = `linky azure task <preview|apply|reconcile|target>
  preview --parent <HU> --title "…" --description "…"        Task nueva bajo una HU existente
          [--activity …] [--subactivity …] [--estimate h] [--completed h] [--start-date YYYY-MM-DD]
          [--target YYYY-MM-DD]   entrega planeada (Target Date), el mismo día del inicio y dentro del sprint; por defecto el día de inicio, 17:00
          [--tags "a;b"] [--assigned-to …] [--field Ref=valor]… [--like <id,id>] [--mention …]
          [--state planeado|en_curso|entregado|"<nombre>"] [--delivery-date YYYY-MM-DD]
  preview --id <Task> [--state …] [--completed h | --hours h] [--delivery-date YYYY-MM-DD] [--target YYYY-MM-DD] [--comment "…"]
          (al avanzar de estado una Task sin Target Date, la completa con su día de inicio o con --target; el inicio se mueve con ella)
  target  --sprint [--set id=YYYY-MM-DD,id=…] [--org …]       vista previa: Target Date que falta en las Tasks del sprint y el inicio el mismo día
  target  --sprint --approve --snapshot <hash> [--preview archivo]   escribe lo aprobado
  evidencias (en los dos): [--evidence "texto"] [--link url]… [--commit url]… [--image captura.png|video.mp4|informe.pdf]…
  apply   --approve --snapshot <hash> [--preview archivo]      escribe lo que la persona aprobó
  reconcile [--preview archivo]                                verifica una escritura incierta
  --date YYYY-MM-DD  día del trabajo (inicio y entrega por defecto) · --org … · --mock (doble HTTP, sin Azure)`;

function num(a: Argv, flag: string): number | undefined {
  const v = a.arg(flag);
  if (v === undefined) return undefined;
  const n = Number(v.replace(",", "."));
  if (!Number.isFinite(n)) throw new Error(`${flag} debe ser un número (p. ej. 2 o 1,5).`);
  return n;
}

function fieldsArg(a: Argv): Record<string, unknown> | undefined {
  const pairs = a.all("--field");
  if (!pairs.length) return undefined;
  const out: Record<string, unknown> = {};
  for (const p of pairs) {
    const i = p.indexOf("=");
    if (i <= 0) throw new Error(`--field inválido: "${p}" (formato Referencia=valor, p. ej. Custom.TicketAsociado=SOL-12)`);
    out[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  }
  return out;
}

function evidenceArg(a: Argv): TaskEvidence | undefined {
  const ev: TaskEvidence = {
    text: a.arg("--evidence"),
    links: a.all("--link"),
    commits: a.all("--commit"),
    images: a.all("--image").map((p) => path.resolve(p)),
  };
  return ev.text || ev.links?.length || ev.commits?.length || ev.images?.length ? ev : undefined;
}

const isMock = (a: Argv) => a.has("--mock") || process.env.LINKY_AZURE_MODE === "mock";

async function access(a: Argv, org: string | undefined, dataDir?: string): Promise<Pick<TaskContext, "organizationUrl" | "auth" | "fetchImpl"> & { modo: "mock" | "http" }> {
  if (isMock(a)) return { organizationUrl: DEMO_ORG, auth: { pat: "doble-de-pruebas" }, fetchImpl: createFakeAzure().fetch, modo: "mock" };
  const acc = await resolveAzureAccess({ org, dataDir });
  return { organizationUrl: acc.organizationUrl, auth: acc.auth, modo: "http" };
}

async function cmdPreview(a: Argv, dataDir?: string): Promise<void> {
  const parentId = Number(a.arg("--parent"));
  const id = Number(a.arg("--id"));
  const creating = Number.isInteger(parentId) && parentId > 0;
  const updating = Number.isInteger(id) && id > 0;
  if (creating === updating) {
    throw new LinkyError("Indica --parent <HU> (crear) o --id <Task> (actualizar).", 'npm run linky -- azure task preview --parent <HU> --title "…" --description "…"');
  }
  const acc = await access(a, a.arg("--org"), dataDir);
  const profile = await profileOrNull(dataDir, { mock: acc.modo === "mock" });
  const today = todayYmd();
  const ctx: TaskContext = {
    ...acc,
    style: (await loadAzureStyle(dataDir)).task,
    profile,
    evidencePolicy: profile?.evidence ?? defaultEvidence(),
    extraHolidays: (await loadRiporProfile(dataDir))?.extraHolidays,
    dateYmd: dateArg(a),
    todayYmd: today,
  };
  const evidence = evidenceArg(a);
  const preview: TaskPreview = creating
    ? await previewTaskCreate(
        {
          parentId,
          title: a.arg("--title") ?? "",
          description: (a.arg("--description") ?? "").replace(/\\n/g, "\n"),
          activity: a.arg("--activity"),
          subActivity: a.arg("--subactivity"),
          estimate: num(a, "--estimate"),
          completed: num(a, "--completed"),
          startDate: a.arg("--start-date"),
          targetDate: a.arg("--target"),
          tags: a.arg("--tags")?.split(/[;,]/).map((t) => t.trim()).filter(Boolean),
          assignedTo: a.arg("--assigned-to"),
          fields: fieldsArg(a),
          like: (a.arg("--like") ?? "").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0),
          evidence,
          mention: a.arg("--mention"),
          state: a.arg("--state"),
          deliveryDate: a.arg("--delivery-date"),
        },
        ctx,
      )
    : await previewTaskUpdate(
        {
          id,
          state: a.arg("--state"),
          completed: num(a, "--completed"),
          addHours: num(a, "--hours"),
          deliveryDate: a.arg("--delivery-date"),
          targetDate: a.arg("--target"),
          evidence,
          comment: a.arg("--comment")?.replace(/\\n/g, "\n"),
          fields: fieldsArg(a),
        },
        ctx,
      );
  const out = a.arg("--out") ?? path.join(linkyDataDir(dataDir), "last-task-preview.json");
  await writePrivateJson(out, preview);
  printJson({
    modo: acc.modo,
    accion: preview.kind === "create" ? "crear Task" : "actualizar Task",
    snapshotHash: preview.snapshotHash,
    mostrarAlUsuario: preview.mostrarAlUsuario,
    campos: preview.campos,
    avisos: preview.avisos,
    blockers: preview.blockers,
    archivo: out,
    siguiente: preview.blockers.length
      ? "Resolver los bloqueos (preguntar a la persona lo que falte) y repetir el preview."
      : `Mostrar a la persona y, solo con su sí: npm run linky -- azure task apply --approve --snapshot ${preview.snapshotHash}${acc.modo === "mock" ? " --mock" : ""}`,
  });
  if (preview.blockers.length) process.exitCode = 1;
}

async function readPreview(a: Argv, dataDir?: string): Promise<TaskPreview> {
  const file = a.arg("--preview") ?? path.join(linkyDataDir(dataDir), "last-task-preview.json");
  try {
    return await readJsonFile<TaskPreview>(file);
  } catch (e) {
    if (e instanceof MissingFileError) throw new Error("No hay preview de Task: ejecuta primero azure task preview.");
    throw e;
  }
}

async function cmdTarget(a: Argv, dataDir?: string): Promise<void> {
  if (!a.has("--sprint")) throw new LinkyError("azure task target actúa sobre el sprint actual: agrega --sprint.", "npm run linky -- azure task target --sprint");
  const file = a.arg("--preview") ?? path.join(linkyDataDir(dataDir), "last-target-preview.json");
  if (a.has("--approve")) {
    let preview: TargetPreview;
    try {
      preview = await readJsonFile<TargetPreview>(file);
    } catch (e) {
      if (e instanceof MissingFileError) throw new Error("No hay preview de Target Date: ejecuta primero azure task target --sprint.");
      throw e;
    }
    const acc = await access(a, preview.organizationUrl, dataDir);
    if (acc.modo === "http" && acc.organizationUrl !== preview.organizationUrl) throw new Error("La organización del preview no coincide con la credencial.");
    const r = await applyTargetPreview(preview, { approved: true, snapshot: a.arg("--snapshot") }, { auth: acc.auth, fetchImpl: acc.fetchImpl, dataDir });
    printJson({ modo: acc.modo, ...r });
    if (!r.ok) process.exitCode = 1;
    return;
  }
  const acc = await access(a, a.arg("--org"), dataDir);
  const { set, errors } = parseTargetSet(a.all("--set"));
  const preview = await previewTargetFix({
    organizationUrl: acc.organizationUrl,
    auth: acc.auth,
    fetchImpl: acc.fetchImpl,
    // --today solo en --mock: fija "hoy" para probar sin depender del calendario real.
    todayYmd: acc.modo === "mock" && a.arg("--today") ? assertYmd(a.arg("--today")!, "--today") : todayYmd(),
    set,
    setErrors: errors,
    extraHolidays: (await loadRiporProfile(dataDir))?.extraHolidays,
  });
  await writePrivateJson(file, preview);
  printJson({
    modo: acc.modo,
    accion: "poner Target Date en las Tasks del sprint",
    snapshotHash: preview.snapshotHash,
    mostrarAlUsuario: preview.mostrarAlUsuario,
    cambios: preview.changes,
    avisos: preview.avisos,
    blockers: preview.blockers,
    archivo: file,
    siguiente: preview.blockers.length
      ? "Resolver los bloqueos y repetir el preview."
      : preview.changes.length
        ? `Mostrar a la persona y, solo con su sí: npm run linky -- azure task target --sprint --approve --snapshot ${preview.snapshotHash}${acc.modo === "mock" ? " --mock" : ""}`
        : "Nada que aplicar.",
  });
  if (preview.blockers.length) process.exitCode = 1;
}

export async function runAzureTask(sub: string | undefined, a: Argv, dataDir?: string): Promise<void> {
  if (sub === "preview") return cmdPreview(a, dataDir);
  if (sub === "target") return cmdTarget(a, dataDir);
  if (sub === "apply") {
    if (!a.has("--approve")) throw new Error("azure task apply requiere --approve (aprobación explícita de la persona).");
    const preview = await readPreview(a, dataDir);
    const acc = await access(a, preview.organizationUrl, dataDir);
    if (acc.modo === "http" && acc.organizationUrl !== preview.organizationUrl) throw new Error("La organización del preview no coincide con la credencial.");
    const r = await applyTaskPreview(preview, { approved: true, snapshot: a.arg("--snapshot") }, { auth: acc.auth, fetchImpl: acc.fetchImpl, dataDir });
    printJson({ modo: acc.modo, ...r });
    return;
  }
  if (sub === "reconcile") {
    const preview = await readPreview(a, dataDir);
    const acc = await access(a, preview.organizationUrl, dataDir);
    printJson({ modo: acc.modo, resultados: await reconcileTaskPreview(preview, { auth: acc.auth, fetchImpl: acc.fetchImpl, dataDir }) });
    return;
  }
  printUsage(USAGE, sub);
}
