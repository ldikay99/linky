/**
 * Panel de Azure: el tablero del sprint, el detalle de cada item, los cambios con vista previa y las solicitudes al líder.
 * Corre el mismo CLI que el chat, con la credencial y el alcance de la persona (LINKY_ACCESS): qué ve y qué puede cambiar
 * lo decide el núcleo, no esta ruta. Aplicar exige la huella de una propuesta que esta misma persona acaba de ver.
 */
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AzureApplied, AzureBoard, AzureProjects, AzureProposal, HuGrantView, HuPermissionChange, HuPermissionView } from "../shared/protocol.js";
import { roleCan } from "../shared/roles.js";
import { teamOf } from "./linky/access.js";
import { activateHu, deactivateHu, mayManage, type HuChange } from "./linky/huPermission.js";
import type { HuGrant } from "./store/db.js";
import { Schemas } from "../shared/schemas.js";
import { bad, parse } from "./http.js";
import { cliError } from "./linky/cliError.js";
import { manageReason } from "./linky/permissions.js";
import type { Requests } from "./linky/requests.js";
import { cli, type CliResult, type createWorkspaces } from "./linky/workspace.js";
import type { Store } from "./store/db.js";
import type { Uso } from "./uso/index.js";
import { textosDeArchivo } from "./uso/salientes.js";
import { DANINO } from "./work/azureWork.js";

const perMinute = (max: number) => ({ config: { rateLimit: { max, timeWindow: "1 minute" } } });
/** Una propuesta sin aplicar se olvida: Azure ya pudo cambiar. */
const KEEP_MS = 30 * 60_000;
const MAX_OPEN = 10;

export function registerAzureRoutes(app: FastifyInstance, deps: { store: Store; workspaces: ReturnType<typeof createWorkspaces>; requests: Requests; uso?: Uso }) {
  const { store, workspaces, requests } = deps;
  const run = (req: FastifyRequest, args: string[], timeoutMs = 120_000) => cli(workspaces.forUser(req.user!), ["azure", ...args], { timeoutMs });
  const failed = (r: CliResult) => cliError(r.text);
  /** Organización y proyecto pedidos; sin ellos, el CLI usa los del perfil. Con qué credencial entra también lo decide él. */
  const placeArgs = (p: { org?: string; proyecto?: string }) => [...(p.org ? [`--org=${p.org}`] : []), ...(p.proyecto ? [`--project=${p.proyecto}`] : [])];

  app.get("/api/azure/projects", perMinute(20), async (req, reply) => {
    const r = await run(req, ["projects"]);
    return r.ok ? (r.json as AzureProjects) : bad(reply, failed(r), 422);
  });

  app.get("/api/azure/board", perMinute(30), async (req, reply) => {
    const q = parse(Schemas.azureBoard, req.query, reply);
    if (!q) return;
    const r = await run(req, ["board", ...(q.sprint ? [`--sprint=${q.sprint}`] : []), ...placeArgs(q)]);
    return r.ok ? (r.json as AzureBoard) : bad(reply, failed(r), 422);
  });

  app.get("/api/azure/items/:id", perMinute(60), async (req, reply) => {
    const p = parse(Schemas.azureItem, req.params, reply);
    const q = p && parse(Schemas.azurePlace, req.query, reply);
    if (!p || !q) return;
    const r = await run(req, ["item", `--id=${p.id}`, ...placeArgs({ org: q.org })]);
    return r.ok ? r.json : bad(reply, failed(r), 422);
  });

  // ---- cambios: propuesta → la persona la ve → aplicar esa, y solo esa
  const open = new Map<string, { user: string; file: string; at: number }>();
  const drop = async (hash: string) => {
    const p = open.get(hash);
    open.delete(hash);
    if (p) await rm(p.file, { force: true }).catch(() => undefined);
  };

  app.post("/api/azure/changes", perMinute(30), async (req, reply) => {
    const b = parse(Schemas.azureChanges, req.body, reply);
    if (!b) return;
    const me = req.user!.id;
    for (const [h, p] of open) if (Date.now() - p.at > KEEP_MS) await drop(h);
    const mine = [...open].filter(([, p]) => p.user === me);
    if (mine.length >= MAX_OPEN) await drop(mine[0][0]);
    const file = path.join(workspaces.forUser(req.user!).scratchDir, `manage-${randomUUID()}.json`);
    const r = await run(req, ["manage", "preview", `--actions=${JSON.stringify(b.acciones)}`, `--out=${file}`, ...placeArgs(b)], 180_000);
    const j = r.json as { snapshotHash?: string; mostrarAlUsuario?: string[]; avisos?: string[]; blockers?: string[] } | null;
    if (!j?.snapshotHash) return bad(reply, failed(r), 422);
    const pide = await manageReason((await store.userById(me))?.permissionMode ?? "normal", file, b.acciones);
    if (r.ok && j.mostrarAlUsuario?.length) open.set(j.snapshotHash, { user: me, file, at: Date.now() });
    else await rm(file, { force: true }).catch(() => undefined);
    return { snapshot: j.snapshotHash, cambios: j.mostrarAlUsuario ?? [], avisos: j.avisos ?? [], bloqueos: j.blockers ?? [], pide } satisfies AzureProposal;
  });

  app.post("/api/azure/changes/apply", perMinute(30), async (req, reply) => {
    const b = parse(Schemas.azureApply, req.body, reply);
    if (!b) return;
    const p = open.get(b.snapshot);
    if (!p || p.user !== req.user!.id || Date.now() - p.at > KEEP_MS) return bad(reply, "Esta propuesta ya no está vigente: prepárala de nuevo.", 409);
    // Lo aplica la persona con su clic: si la revisión no contesta, sigue.
    if (deps.uso && (await deps.uso.salida(req.user!.id, "azure_manage_apply", "Panel de Azure", (await textosDeArchivo(p.file)) ?? [])) === "danino") {
      await drop(b.snapshot);
      return bad(reply, DANINO, 422);
    }
    if (!open.has(b.snapshot)) return bad(reply, "Esta propuesta ya no está vigente: prepárala de nuevo.", 409);
    open.delete(b.snapshot); // una sola vez, aunque haya dos clics
    const r = await run(req, ["manage", "apply", "--approve", `--snapshot=${b.snapshot}`, `--preview=${p.file}`], 300_000);
    const j = r.json as AzureApplied | null;
    await store.audit(req.user!.id, "azure.manage", j?.resultados ? `${j.resultados.filter((x) => x.ok).length} de ${j.resultados.length} cambios` : "error");
    await rm(p.file, { force: true }).catch(() => undefined);
    return j?.resultados ? j : bad(reply, failed(r), 422);
  });

  // ---- «Puedo crear HU»: la persona, su líder (a su equipo) o un admin; se comprueba en Azure sin crear nada
  const grants = (list: HuGrant[]): HuGrantView[] => list.map(({ org, proyecto, estado, at }) => ({ org, proyecto, estado, at }));
  const view = (c: HuChange): HuPermissionChange => ({ ...c, proyectos: grants(c.proyectos) });
  app.get("/api/azure/hu-permission", perMinute(60), async (req) => {
    const me = (await store.userById(req.user!.id)) ?? req.user!;
    const team = roleCan(me.role).teamView ? await teamOf(store, me) : [];
    return {
      porRol: roleCan(me.role).createHu,
      proyectos: grants(me.huProjects ?? []),
      ...(team.length ? { equipo: team.map((u) => ({ id: u.id, nombre: u.name, porRol: roleCan(u.role).createHu, proyectos: grants(u.huProjects ?? []) })) } : {}),
    } satisfies HuPermissionView;
  });
  app.post("/api/azure/hu-permission", perMinute(20), async (req, reply) => {
    const b = parse(Schemas.huPermission, req.body, reply);
    if (!b) return;
    const me = req.user!;
    return view(b.quitar ? await deactivateHu(store, me, me, b) : await activateHu(store, workspaces.forUser(me), me, me, b));
  });
  app.post("/api/team/hu-permission/:id", perMinute(20), async (req, reply) => {
    const p = parse(Schemas.requestId, req.params, reply);
    const b = p && parse(Schemas.huPermission, req.body, reply);
    if (!p || !b) return;
    const target = await store.userById(p.id);
    // Otra persona solo si es de su equipo (o es admin); a cualquier otra, como si no existiera.
    if (!target || target.id === req.user!.id || !(await mayManage(store, req.user!, target))) return bad(reply, "Esa persona no está en tu equipo.", 404);
    if (!b.quitar && !b.proyecto) return bad(reply, "Indica el proyecto de Azure.", 400);
    return view(b.quitar ? await deactivateHu(store, req.user!, target, b) : await activateHu(store, workspaces.forUser(target), req.user!, target, b));
  });

  // ---- solicitudes al líder
  app.get("/api/requests", perMinute(60), async (req) => requests.list(req.user!));
  app.post("/api/requests", perMinute(20), async (req, reply) => {
    const b = parse(Schemas.request, req.body, reply);
    return b ? requests.send(req.user!, b.texto, b.items, b.para) : undefined;
  });
  app.post("/api/requests/:id", perMinute(30), async (req, reply) => {
    const p = parse(Schemas.requestId, req.params, reply);
    const b = p && parse(Schemas.settleRequest, req.body, reply);
    if (!p || !b) return;
    await requests.settle(req.user!, p.id, b.estado, b.respuesta);
    return requests.list(req.user!);
  });
}
