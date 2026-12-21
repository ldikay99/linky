/**
 * Escribe en Azure un preview de `manage.ts` ya aprobado: primero los sprints, luego las HU, sus Tasks y los cambios.
 * Nada se escribe si el item cambió desde el preview (revisión), y cada paso lleva su registro: una respuesta incierta no
 * se repite a ciegas. Lo que falla se dice paso por paso; lo demás sigue.
 */
import { beginPending, buildClientKey, getJournal, isUncertainError, markCompleted, markFailed, markUnknown } from "../apply/idempotency.js";
import { errorLine } from "../security/redact.js";
import { linkyClientKeyMarker } from "./attachments.js";
import { createHttpAzureClient, type AzureClient, type JsonPatch } from "./client.js";
import { azureFetch, azureJsonHeaders, mapLimited, type AzureCredentials } from "./http.js";
import { hashManage, REF, type ManagePreview, type SprintStep, type Step } from "./manage.js";
import { deniedNote, isHuDenied } from "./huPermission.js";
import { HU_TYPE, type WriteScope } from "./scope.js";

/** `permisoHuRetirado`: Azure negó crear una HU en ese proyecto; quien llama quita «Puedo crear HU» ahí (ver huPermission.ts). */
export type ManageResult = { ok: boolean; resultados: Array<{ ok: boolean; id?: number; url?: string; detalle: string }>; permisoHuRetirado?: { organizacion: string; proyecto: string }; mensaje?: string };

/** Escrituras a la vez: rápido con un sprint entero, sin que Azure empiece a rechazar. */
const PARALLEL = 5;

export async function applyManage(
  preview: ManagePreview,
  approval: { approved: boolean; snapshot?: string },
  ctx: { auth: AzureCredentials; scope: WriteScope | null; fetchImpl?: typeof fetch; dataDir?: string },
): Promise<ManageResult> {
  if (approval.approved !== true) throw new Error("Escritura sin aprobación: muestra el preview a la persona y aplica solo con su sí.");
  if (!approval.snapshot) throw new Error("Falta --snapshot (huella del preview aprobado).");
  if (hashManage(preview) !== preview.snapshotHash || approval.snapshot !== preview.snapshotHash) throw new Error("La huella aprobada no coincide con este preview: genera uno nuevo y muéstralo de nuevo.");
  if (preview.blockers.length) throw new Error(`El preview tiene bloqueos: ${preview.blockers.join(" | ")}`);
  if (ctx.scope?.role === "usuario" && preview.steps.some((s) => s.kind.startsWith("sprint"))) throw new Error("Fuera de tu alcance: los sprints los gestiona tu líder.");

  const org = preview.organizationUrl;
  const itemUrl = (project: string, id: number) => `${org}/${encodeURIComponent(project)}/_workitems/edit/${id}`;
  const clients = new Map<string, AzureClient>();
  const client = (p: string) => {
    const c = clients.get(p) ?? createHttpAzureClient({ organizationUrl: org, project: p, ...ctx.auth }, ctx.fetchImpl);
    clients.set(p, c);
    return c;
  };
  const send = async <R>(method: string, path: string, body?: unknown): Promise<R> => {
    const res = await azureFetch(ctx.fetchImpl ?? fetch, `${org}${path}`, { method, headers: azureJsonHeaders(ctx.auth), body });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return (res.status === 204 ? {} : await res.json()) as R;
  };
  // El registro es un solo archivo: se escribe de a uno aunque las escrituras en Azure vayan a la vez.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <R>(fn: () => Promise<R>): Promise<R> => {
    const r = queue.then(fn);
    queue = r.catch(() => undefined);
    return r;
  };
  const created = new Map<number, number>();
  let huDenied: ReturnType<typeof deniedNote> | undefined;
  const parentLink = (project: string, id: number) => ({ op: "add", path: "/relations/-", value: { rel: "System.LinkTypes.Hierarchy-Reverse", url: `${org}/${encodeURIComponent(project)}/_apis/wit/workItems/${id}` } });

  const writeSprint = async (s: SprintStep) => {
    const p = encodeURIComponent(s.project);
    const node = `/${p}/_apis/wit/classificationnodes/iterations${s.path.split("\\").slice(1).map((x) => `/${encodeURIComponent(x)}`).join("")}`;
    const attributes = s.start && s.finish ? { startDate: `${s.start}T00:00:00Z`, finishDate: `${s.finish}T00:00:00Z` } : undefined;
    const body = { ...(s.name ? { name: s.name } : {}), ...(attributes ? { attributes } : {}) };
    if (s.kind === "sprint_delete") await send("DELETE", `${node}?$reclassifyId=${s.reclassify}&api-version=7.1`);
    else if (s.kind === "sprint_update") await send("PATCH", `${node}?api-version=7.1`, body);
    else {
      const made = await send<{ identifier: string }>("POST", `${node}?api-version=7.1`, body);
      for (const t of s.teams ?? []) await send("POST", `/${p}/${encodeURIComponent(t)}/_apis/work/teamsettings/iterations?api-version=7.1`, { id: made.identifier });
    }
  };
  const write = async (s: Step, key: string): Promise<number | undefined> => {
    if (s.kind === "update") {
      const patch: JsonPatch = Object.entries(s.fields).map(([k, value]) => ({ op: "add", path: `/fields/${k}`, value }));
      if (s.dropRelation !== undefined) patch.push({ op: "remove", path: `/relations/${s.dropRelation}`, value: undefined });
      if (s.parentId) patch.push(parentLink(s.project, s.parentId));
      await client(s.project).updateWorkItem(s.id, patch, { ifMatchRev: s.rev });
      return s.id;
    }
    if (s.kind === "create") {
      const parent = s.parentStep !== undefined ? created.get(s.parentStep) : s.parentId;
      const fields = { ...s.fields, [REF.desc]: `${String(s.fields[REF.desc] ?? "")}${linkyClientKeyMarker(key)}` };
      const patch: JsonPatch = Object.entries(fields).map(([k, value]) => ({ op: "add", path: `/fields/${k}`, value }));
      if (parent) patch.push(parentLink(s.project, parent));
      return (await client(s.project).createWorkItem(s.type, patch)).id;
    }
    await writeSprint(s);
    return undefined;
  };

  const results: ManageResult["resultados"] = preview.steps.map((s) => ({ ok: false, detalle: `${s.resumen}. No se hizo.` }));
  const done = (s: Step, i: number, id: number | undefined) => {
    if (id) created.set(i, id);
    results[i] = { ok: true, ...(id ? { id, url: itemUrl(s.project, id) } : {}), detalle: s.resumen };
  };
  const doStep = async ([s, i]: readonly [Step, number]) => {
    const fail = (why: string) => {
      results[i] = { ok: false, ...(s.kind === "update" ? { id: s.id, url: itemUrl(s.project, s.id) } : {}), detalle: `${s.resumen}. ${why}` };
    };
    const key = buildClientKey(["manage", org, preview.snapshotHash.slice(0, 24), i]);
    const prev = await inTurn(() => getJournal(key, ctx.dataDir));
    if (prev?.status === "completed" || prev?.status === "reconciled") return done(s, i, prev.workItemId || undefined);
    if (prev?.status === "pending" || prev?.status === "unknown") return fail("Un intento anterior quedó incierto: revisa en Azure si quedó y prepara uno nuevo.");
    if (s.kind === "create" && s.parentStep !== undefined && !created.has(s.parentStep)) return fail("No se hizo porque su HU no se creó.");
    await inTurn(() => beginPending({ key, action: `manage-${s.kind}`, previewSnapshotHash: preview.snapshotHash, dataDir: ctx.dataDir }));
    try {
      const id = await write(s, key);
      await inTurn(() => markCompleted(key, id ?? 0, ctx.dataDir));
      done(s, i, id);
    } catch (e) {
      const msg = errorLine(e);
      const unsure = isUncertainError(e);
      // ¿Alcanzó a crearse? La marca de la descripción lo dice.
      const [found] = unsure && s.kind === "create" ? await client(s.project).queryByClientKeyMarker(key).catch(() => []) : [];
      if (found) {
        await inTurn(() => markCompleted(key, found, ctx.dataDir));
        return done(s, i, found);
      }
      await inTurn(() => (unsure ? markUnknown(key, msg, ctx.dataDir) : markFailed(key, msg, ctx.dataDir)));
      if (unsure) fail(`Azure no respondió (${msg}): revisa si quedó antes de repetir.`);
      else if (s.kind === "update" && /HTTP 412|TF26071/.test(msg)) fail("Cambió en Azure después de la propuesta: no se escribió; prepara una nueva.");
      else if (s.kind === "create" && HU_TYPE.test(s.type) && isHuDenied(msg)) {
        huDenied = deniedNote({ organizationUrl: org, project: s.project });
        fail(`Azure no te dejó crear la HU en «${s.project}»: pídesela a tu líder.`);
      } else fail(msg);
    }
  };

  const all = preview.steps.map((s, i) => [s, i] as const);
  // Lo demás puede ir en un sprint nuevo: si un sprint falla, no se sigue.
  for (const x of all.filter(([s]) => s.kind === "sprint_create" || s.kind === "sprint_update")) {
    await doStep(x);
    if (!results[x[1]].ok) return { ok: false, resultados: results };
  }
  const batch = (pick: (s: Step) => boolean) => mapLimited(all.filter(([s]) => pick(s)), doStep, PARALLEL);
  await batch((s) => s.kind === "create" && s.parentStep === undefined);
  await batch((s) => s.kind === "create" && s.parentStep !== undefined);
  await batch((s) => s.kind === "update");
  await batch((s) => s.kind === "sprint_delete");
  return { ok: results.every((r) => r.ok), resultados: results, ...huDenied };
}
