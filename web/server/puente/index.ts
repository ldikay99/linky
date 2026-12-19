/**
 * Google sin navegador ni Google Cloud: arma el puente, las hojas, el enlace de Google Chat y la conexión de Ripor, y registra
 * sus rutas. Las del puente y la de Ripor no llevan sesión de Linky: las autoriza una llave o un código de un solo uso.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { chatWebhookUrl } from "../../../agent/lib/chat/webhook.js";
import { MSG } from "../../shared/messages.js";
import { LAP_BODY_BYTES, PuenteSchemas, SheetSchemas, googleCouldReach, type BridgeSetup } from "../../shared/puente.js";
import { leadsTeam } from "../../shared/roles.js";
import { PlanSchemas } from "../../shared/plan.js";
import { Schemas } from "../../shared/schemas.js";
import type { Config } from "../config.js";
import { bad, parse } from "../http.js";
import type { Connectors } from "../linky/connectors.js";
import type { createWorkspaces } from "../linky/workspace.js";
import type { Store } from "../store/db.js";
import { BRIDGE_URL, LAPS_PER_MINUTE, createPuente, type PuenteLimits } from "./puente.js";
import { registerRiporHandOff } from "./ripor.js";
import { bridgeFiles } from "./script.js";
import { createSheets, type Sheets } from "./sheets.js";
import { createDrive, type Drive } from "./drive.js";

/** Con qué dirección de Linky se publicó el script (solo habla con esa). */
const BRIDGE_ORIGIN = "google.puente.origen";
const limited = (max: number) => ({ config: { rateLimit: { max, timeWindow: "1 minute" } } });
const admin = (max: number) => ({ config: { role: "admin" as const, rateLimit: { max, timeWindow: "1 minute" } } });
/** Sin sesión: el límite va por IP. */
const own = (max: number) => ({ config: { ownKey: true as const, rateLimit: { max, timeWindow: "1 minute" } } });

export type Google = { puente: ReturnType<typeof createPuente>; sheets: Sheets; drive: Drive };

export function registerPuente(app: FastifyInstance, deps: { config: Config; store: Store; workspaces: ReturnType<typeof createWorkspaces>; connectors: Connectors; limits?: PuenteLimits; onNeed?: (userId: string) => void }): Google {
  const { config, store, workspaces, connectors } = deps;
  const puente = createPuente({ store, origin: new URL(config.publicUrl).origin, onNeed: deps.onNeed, ...deps.limits, onChange: (u) => connectors.invalidate(u, "google") });
  const sheets = createSheets({ store, puente });
  workspaces.extra.google = puente.forCli;

  // ---- lo que llama el script
  app.post("/api/puente/canje", own(60), async (req, reply) => {
    const body = parse(PuenteSchemas.canje, req.body, reply);
    if (!body) return;
    const r = await puente.exchange(body);
    return reply.code("error" in r ? 409 : 200).send(r);
  });
  // La llave se revisa antes de leer el cuerpo: sin ella no se recibe nada.
  const people = new WeakMap<FastifyRequest, NonNullable<Awaited<ReturnType<typeof puente.personOf>>>>();
  app.post(
    "/api/puente/vuelta",
    {
      // Todas las personas llegan desde las mismas direcciones de Google: el límite es de cada una, ya reconocida por su llave. Con uno
      // por IP, las vueltas de unas agotaban el de todas, y a cada script rechazado le toca esperar más de un minuto.
      config: { ownKey: true, rateLimit: { max: deps.limits?.lapsPerMinute ?? LAPS_PER_MINUTE, timeWindow: "1 minute", keyGenerator: (req) => `puente:${people.get(req)!.user.id}` } },
      bodyLimit: LAP_BODY_BYTES,
      onRequest: async (req, reply) => {
        const who = await puente.personOf(req.headers.authorization);
        if (!who) return reply.code(401).send({ revocada: true });
        people.set(req, who);
      },
    },
    async (req, reply) => (await puente.lap(people.get(req)!, req.body)) ?? bad(reply, MSG.tooMany, 429),
  );

  // ---- conectar y desconectar
  app.get("/api/connectors/google/puente", limited(120), async (req) => puente.status(req.user!));
  app.post("/api/connectors/google/puente/start", limited(10), async (req) => puente.begin(req.user!));
  // Por el navegador: lo que pasa la página de Google llega con la sesión de la persona, como cualquier petición suya.
  app.post("/api/connectors/google/puente/join", limited(30), async (req, reply) => {
    const body = parse(PuenteSchemas.canje, req.body, reply);
    return body && puente.join(req.user!, body);
  });
  app.post("/api/connectors/google/puente/lap", { ...limited(120), bodyLimit: LAP_BODY_BYTES }, async (req, reply) => (await puente.browserLap(req.user!, req.body)) ?? bad(reply, MSG.tooMany, 429));
  app.post("/api/connectors/google/puente/disconnect", limited(10), async (req) => {
    await puente.disconnect(req.user!);
    connectors.forget(req.user!, "google");
    await store.audit(req.user!.id, "connector.google.disconnect", "ok");
    return { ok: true };
  });

  // ---- hojas de cálculo
  app.get("/api/sheets", limited(60), async (req) => sheets.view(req.user!));
  app.post("/api/sheets", limited(10), async (req, reply) => {
    const body = parse(SheetSchemas.link, req.body, reply);
    return body && sheets.link(req.user!, body.enlace);
  });
  app.put<{ Params: { id: string } }>("/api/sheets/:id/shares", limited(30), async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    const body = id && parse(SheetSchemas.shares, req.body, reply);
    if (!id || !body) return;
    await sheets.setShares(req.user!, id, body.personas);
    return sheets.view(req.user!);
  });
  app.delete<{ Params: { id: string } }>("/api/sheets/:id", limited(30), async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    if (!id) return;
    if (!(await sheets.remove(req.user!, id))) return bad(reply, MSG.sheetNotFound, 404);
    await store.audit(req.user!.id, "sheets.unlink");
    return { ok: true };
  });
  // ---- plan de trabajo del área (líder)
  app.get<{ Params: { id: string } }>("/api/sheets/:id/plan/sugerido", limited(20), async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    const q = id && parse(PlanSchemas.suggest, req.query, reply);
    return id && q ? sheets.suggestPlan(req.user!, id, q.gid) : undefined;
  });
  app.put<{ Params: { id: string } }>("/api/sheets/:id/plan", limited(30), async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    const body = id && parse(PlanSchemas.format, req.body, reply);
    return id && body ? sheets.setPlan(req.user!, id, body.formato) : undefined;
  });
  app.delete<{ Params: { id: string } }>("/api/sheets/:id/plan", limited(30), async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    return id ? sheets.setPlan(req.user!, id, null) : undefined;
  });
  app.post<{ Params: { id: string } }>("/api/sheets/:id/plan/pestanas", limited(10), async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    const body = id && parse(PlanSchemas.tab, req.body, reply);
    return id && body ? sheets.planTab(req.user!, id, body) : undefined;
  });
  app.post<{ Params: { id: string } }>("/api/sheets/changes/:id/undo", limited(20), async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    return id ? sheets.prepareUndo(req.user!, id) : undefined;
  });
  app.post<{ Params: { id: string } }>("/api/sheets/changes/:id/apply", limited(20), async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    const body = id && parse(SheetSchemas.apply, req.body, reply);
    if (!id || !body) return;
    const r = await sheets.apply(req.user!, id, body.snapshot);
    return r.ok ? { ok: true } : bad(reply, r.text, 409);
  });
  app.post<{ Params: { id: string } }>("/api/sheets/changes/:id/confirm", limited(20), async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    const body = id && parse(SheetSchemas.confirm, req.body, reply);
    if (!id || !body) return;
    await sheets.confirm(req.user!, id, body.quedo);
    return { ok: true };
  });

  // ---- Google Chat por el enlace del espacio
  app.get("/api/connectors/chat/space", limited(60), async (req) => {
    const s = await puente.chatSpaceOf(req.user!);
    return { espacio: s ? { nombre: s.name, propio: s.own, equipo: s.team } : null, puedeCompartir: leadsTeam(req.user!.role) };
  });
  app.put("/api/connectors/chat/space", limited(10), async (req, reply) => {
    const body = parse(SheetSchemas.chatSpace, req.body, reply);
    if (!body) return;
    const url = chatWebhookUrl(body.enlace);
    if (!url || !new URL(url).searchParams.get("key") || !new URL(url).searchParams.get("token")) return bad(reply, MSG.chatLink);
    await store.setChatSpace(req.user!.id, { url, name: body.nombre, team: body.equipo && leadsTeam(req.user!.role) });
    connectors.invalidate(req.user!, "chat");
    await store.audit(req.user!.id, "connector.chat.connect", "ok");
    return { ok: true };
  });
  app.delete("/api/connectors/chat/space", limited(10), async (req) => {
    await store.setChatSpace(req.user!.id, null);
    connectors.forget(req.user!, "chat");
    await store.audit(req.user!.id, "connector.chat.disconnect", "ok");
    return { ok: true };
  });

  registerRiporHandOff(app, { store, origin: new URL(config.publicUrl).origin, workspaceFor: (u) => workspaces.forUser(u), onChange: (u) => connectors.invalidate(u, "ripor") });

  // ---- publicar el puente (admin)
  app.get("/api/admin/google/bridge", admin(30), async (): Promise<BridgeSetup> => {
    const origen = new URL(config.publicUrl).origin;
    const people = (await store.listUsers()).filter((u) => !u.disabledAt);
    const [url, before] = await Promise.all([store.platformSetting(BRIDGE_URL), store.platformSetting(BRIDGE_ORIGIN)]);
    return { url, modo: googleCouldReach(origen) ? "directo" : "navegador", cambio: url !== null && before !== null && before !== origen, origen, archivos: await bridgeFiles(origen), conectadas: await store.bridgesConnected(people.map((u) => u.id)), personas: people.length };
  });
  app.put("/api/admin/google/bridge", admin(10), async (req, reply) => {
    const body = parse(SheetSchemas.bridgeUrl, req.body, reply);
    if (!body) return;
    await store.setPlatformSetting(BRIDGE_URL, body.url || null);
    await store.setPlatformSetting(BRIDGE_ORIGIN, body.url ? new URL(config.publicUrl).origin : null);
    await store.audit(req.user!.id, "admin.google.bridge", body.url ? "publicado" : "quitado");
    return { ok: true };
  });

  return { puente, sheets, drive: createDrive({ puente }) };
}

/** Retención de lo leído de Google (una pasada por persona). */
export async function purgeGoogle(store: Store): Promise<void> {
  for (const id of await store.userIds()) await store.purgeGoogle(id, Date.now());
}
