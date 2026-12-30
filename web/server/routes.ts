/**
 * Rutas de la API. Todas exigen sesión (ver auth.ts) y validan su entrada con las mismas reglas que la interfaz
 * (shared/schemas.ts); los errores salen con los mensajes de shared/messages.ts.
 */
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { DOC_FORMATS, type DocFormat } from "../shared/documents.js";
import { exportDocument } from "./documents/index.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { UserRow } from "./store/db.js";
import { transcribe } from "ai";
import { STT_CODE, cleanTranscript, transcriptionOptions } from "../shared/dictation.js";
import { MSG } from "../shared/messages.js";
import type { Attachment, ConversationSummary, FileKind, GitHubDeviceCheck, GitHubDeviceStart, SessionInfo } from "../shared/protocol.js";
import { LIMITS, Schemas, memorySchema } from "../shared/schemas.js";
import { NEW_TITLE, closeInterrupted, runTurn, type Deps, type TurnInput } from "./chat/engine.js";
import { createJobs, type Listener, type Watch } from "./chat/jobs.js";
import { isExpected } from "./errors.js";
import { sniff, sniffAudio } from "./files/sniff.js";
import { githubClientId, githubHost } from "../../agent/lib/dev/github.js";
import { loadAzureOrgs } from "../../agent/lib/azure/orgs.js";
import { isAdmin } from "../shared/roles.js";
import { quickSeconds } from "./files/tracks.js";
import { VIDEO, tooLong } from "../shared/video.js";
import { registerPageRoutes } from "./files/pageRoutes.js";
import { bad, parse } from "./http.js";
import { cliError } from "./linky/cliError.js";
import { editEvidence } from "./linky/evidenceEdit.js";
import type { Connectors } from "./linky/connectors.js";
import { createHoursReports, type HoursReports } from "./linky/hoursReport.js";
import { teamOf } from "./linky/access.js";
import { uncertainWrites } from "./linky/uncertain.js";
import { createPlatform, type Platform } from "./backup/platform.js";
import { registerPlatformRoutes, watchServerErrors } from "./backup/routes.js";
import { connectorsSource, createIncorporation, registerIncorporationRoutes, type Incorporation } from "./incorporacion.js";
import { registerAzureRoutes } from "./azure.js";
import { checkPending } from "./linky/huPermission.js";
import { registerGoogleRoutes } from "./google.js";
import { createKeepRipor } from "./puente/keepRipor.js";
import { registerPuente, type Google } from "./puente/index.js";
import { BRIDGE_URL, type PuenteLimits } from "./puente/puente.js";
import { registerProfileRoutes } from "./linky/profile.js";
import { registerReportRoutes } from "./reports.js";
import { createTeamReview } from "./review.js";
import { createGoogleChat } from "./work/googleChat.js";
import { browserDriver, createAreaChat, type AreaDriver } from "./work/areaChat.js";
import { createReminders, type Reminders } from "./reminders/reminders.js";
import type { AutomationDeps } from "./work/automations.js";
import { createWork, registerWorkRoutes, type Work } from "./work/index.js";
import { registerReminderRoutes } from "./reminders/routes.js";
import { registerAdminRoutes } from "./security/admin.js";
import type { Argon2Params } from "./security/password.js";
import { createAiHub, isAiHub } from "./ai/hub.js";
import { registerAiRoutes } from "./ai/routes.js";
import { createUso } from "./uso/index.js";
import { registerUsoRoutes } from "./uso/routes.js";


const VERSION = "0.1.0";

/** Límite propio de una ruta, por persona (o por IP sin sesión) y por minuto; además del general de 600. */
const perMinute = (max: number) => ({ config: { rateLimit: { max, timeWindow: "1 minute" } } });

/**
 * Responde por SSE lo que entregue `attach` hasta que termine. Cerrar la conexión solo deja de mirar: el turno sigue en
 * el servidor. `attach` corre con la respuesta ya abierta.
 */
async function streamEvents(reply: FastifyReply, attach: (send: Listener) => Promise<Watch | null> | Watch | null) {
  reply.hijack();
  reply.raw.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
    "X-Content-Type-Options": "nosniff",
  });
  const send: Listener = (e) => {
    if (!reply.raw.destroyed) reply.raw.write(`data: ${JSON.stringify(e)}\n\n`);
  };
  const keepAlive = setInterval(() => !reply.raw.destroyed && reply.raw.write(": ping\n\n"), 15_000);
  const gone = new Promise<void>((r) => reply.raw.once("close", r));
  try {
    const w = await attach(send);
    if (w) {
      await Promise.race([w.ended, gone]);
      w.leave();
    }
  } finally {
    clearInterval(keepAlive);
    reply.raw.end();
  }
}

export function registerRoutes(
  app: FastifyInstance,
  input: Deps & { platform?: Platform; hours?: HoursReports; reminders?: Reminders; incorporation?: Incorporation; passwordParams?: Argon2Params; /** Reloj y revisor simulados (pruebas). */ workOptions?: Partial<Pick<AutomationDeps, "now" | "agente" | "sheets" | "runChat" | "decideChat" | "hoursOf">> & { /** Google Chat simulado: el enlace, el navegador de la cuenta del área y la Chat API. */ chatFetch?: typeof fetch; areaDriver?: AreaDriver | null; googleFetch?: typeof fetch }; /** Esperas y límites del puente de Google (pruebas). */ puente?: PuenteLimits },
  connectors: Connectors,
) {
  // IA de la plataforma: los proveedores que conecta el admin (o, sin ninguno, la del entorno), sin reiniciar.
  const ai = isAiHub(input.ai) ? input.ai : createAiHub({ config: input.config, store: input.store, base: input.ai });
  const uso = createUso({ config: input.config, store: input.store, ai, files: input.files });
  const deps = { ...input, ai, uso, connections: connectors.lines, connectorChanged: connectors.changed };
  const { store, files, workspaces, config } = deps;
  const platform = deps.platform ?? createPlatform(config, store);
  const hours = deps.hours ?? createHoursReports();
  watchServerErrors(app, platform);
  const jobs = createJobs();
  // Mensajes, automatizaciones y avisos. Un pedido programado corre como un chat más de la persona.
  // Google Chat: el enlace del espacio de cada persona (el suyo o el que su líder compartió con el equipo) y la cuenta del área,
  // que lee el espacio con la sesión de su navegador (solo donde Linky puede abrir Chrome o Edge).
  const areaDriver = deps.workOptions?.areaDriver !== undefined ? deps.workOptions.areaDriver : config.areaChatBrowser ? browserDriver(path.join(config.dataDir, "cuenta-area")) : null;
  // Por la Google Chat API si hay cliente OAuth (el servidor); el navegador solo en el equipo de la persona.
  const areaChat = createAreaChat({
    store,
    driver: areaDriver,
    ventana: config.interactiveLogin || Boolean(deps.workOptions?.areaDriver),
    envClient: config.areaChatClient,
    fallbackClient: config.google ? { id: config.google.id, secret: config.google.secret } : null,
    domain: config.google?.domain ?? null,
    fetch: deps.workOptions?.googleFetch,
    now: deps.workOptions?.now,
    log: app.log,
    onChange: (id) => work.live.publish(id, { tipo: "cambio", de: "google" }),
    notify: async (to, title, text) => {
      for (const id of to) await work.notices.send(id, "cuenta", { title, text, link: { tipo: "conectores" } });
    },
  });
  const googleChat = createGoogleChat({ spaceOf: (u) => google.puente.chatSpaceOf(u), area: () => areaChat, ...(deps.workOptions?.chatFetch ? { fetch: deps.workOptions.chatFetch, pauseMs: 0 } : {}) });
  const review = createTeamReview({ store, workspaceFor: (u) => workspaces.forUser(u), publisher: (u) => googleChat.publisher(u) });
  const work: Work = createWork({
    chat: googleChat,
    area: () => areaChat,
    // El informe de horas de cada persona, con sus propias credenciales (el de un equipo, el de cada quien).
    hours: { person: (u) => hours.person(u, workspaces.forUser(u), { force: true }), team: async (people) => (await hours.team(people, (x) => workspaces.forUser(x), { force: true })).people },
    store,
    tenancy: config.tenancy,
    ai,
    uso,
    review,
    workspaceFor: (u) => workspaces.forUser(u),
    log: app.log,
    sheets: () => sheets,
    // Drive y correo van por el mismo puente que las hojas: donde no hay hojas, tampoco hay Drive.
    google: () => (sheets ? { drive: google.drive, watchFiles: google.puente.watchFiles, filesSeen: google.puente.filesSeen, linked: async (u) => (await google.puente.status(u)).enlazado } : undefined),
    hoursOf: async (u, team) => (team ? hours.team(await teamOf(store, u), (x) => workspaces.forUser(x), {}) : hours.person(u, workspaces.forUser(u), {})),
    async runChat(u, conversationId, text) {
      const said = await scheduledTurn(u, conversationId, { kind: "message", text, attachments: [] });
      return { said, waiting: (await store.pendingApprovals(u.id, conversationId)).length };
    },
    // Permitir desde el aviso es lo mismo que tocar Permitir en la tarjeta del chat.
    decideChat: async (u, conversationId, approvalId, approve) => ({ said: await scheduledTurn(u, conversationId, { kind: "approval", approvalId, approve }) }),
    // Las pruebas cambian el reloj, el revisor, las hojas y los turnos programados.
    ...deps.workOptions,
  });
  /** Un turno de la persona lanzado por una automatización: corre como un chat de trabajo más y devuelve lo que dijo. */
  async function scheduledTurn(u: UserRow, conversationId: string, input: TurnInput): Promise<string> {
    await jobs.room(u.id);
    let said = "";
    let failure: unknown = null;
    await jobs.start(
      u.id,
      conversationId,
      async (emit, signal, live) => {
        try {
          await runTurn({ ...deps, hours, sheets, work: { ...work, scheduled: true } }, (await store.userById(u.id)) ?? u, conversationId, input, emit, signal, live);
        } catch (e) {
          if (!isExpected(e)) app.log.error(e);
          else failure = e;
          emit({ type: "done" });
        }
      },
      (e) => void (e.type === "text" && (said += e.delta)),
    ).ended;
    // Un permiso que ya se decidió en el chat se dice como tal.
    if (failure && input.kind === "approval") throw failure;
    return said;
  }
  const google: Google = registerPuente(app, { config, store, workspaces, connectors, limits: deps.puente, onNeed: (id) => work.live.publish(id, { tipo: "cambio", de: "google" }) });
  // En el equipo de una persona Google no alcanza a Linky: sin puente no hay hojas.
  const sheets = config.ownMachine ? undefined : google.sheets;
  const keepRipor = createKeepRipor({ store, workspaceFor: (u) => workspaces.forUser(u), connectors, notices: work.notices, on: !config.ownMachine || config.secretBackend === "vault" });
  const reminders = deps.reminders ?? createReminders({ store, workspaceFor: (u) => workspaces.forUser(u), onPending: (u, text) => work.notices.send(u.id, "recordatorio", { title: "Te falta registrar tu día", text, link: { tipo: "recordatorios" } }), onChange: (u) => work.live.publish(u.id, { tipo: "cambio", de: "recordatorios" }) });
  // Antes de cerrar las conexiones: cada turno se corta, guarda lo que lleva y avisa.
  app.addHook("preClose", async () => {
    work.automations.stop();
    await jobs.shutdown();
  });
  const user = (req: FastifyRequest) => req.user!;
  const ws = (req: FastifyRequest) => workspaces.forUser(user(req));
  const maxMb = Math.round(config.maxUploadBytes / 1024 / 1024);

  // Pública y mínima (la usa el healthcheck de Docker): solo si la base responde. El detalle va en /api/admin/platform.
  app.get("/api/health", async (_req, reply) => {
    const base = await store.userIds().then(() => true, () => false);
    return reply.code(base ? 200 : 503).send({ ok: base, base: base ? "ok" : "error" });
  });

  /** La ventana de Google y Ripor se abre en el equipo donde corre Linky: solo le sirve a su dueña. */
  const windowLogin = (u: UserRow) => config.interactiveLogin && u.role === "owner";

  app.get("/api/session", async (req): Promise<SessionInfo> => {
    const u = user(req);
    return {
      user: { id: u.id, name: u.name, email: u.email, role: u.role, mustChangePassword: config.tenancy === "multi" && u.mustChangePassword, permissionMode: u.permissionMode },
      csrf: req.csrf!,
      ai: ai.status,
      stt: ai.dictation ?? (ai.transcriber ? "server" : "browser"),
      tenancy: config.tenancy,
      maxUploadMb: maxMb,
      interactiveLogin: windowLogin(u),
      googleSignIn: config.google !== null,
      googleBridge: !config.ownMachine && (await store.platformSetting(BRIDGE_URL)) !== null,
      version: VERSION,
    };
  });

  /** Modo de permiso: lo cambia solo la persona, desde la interfaz (el asistente no tiene cómo). Rige desde ya. */
  app.patch("/api/me/permissions", perMinute(30), async (req, reply) => {
    const body = parse(Schemas.permissionMode, req.body, reply);
    if (!body) return;
    await store.updateUser(user(req).id, { permissionMode: body.mode });
    await store.audit(user(req).id, "permissions.mode", body.mode);
    return { ok: true, mode: body.mode };
  });

  /** Su líder: lo elige solo la persona. Le deja ver sus horas y es a quien le llegan sus solicitudes. */
  app.put("/api/me/leader", perMinute(30), async (req, reply) => {
    const body = parse(Schemas.myLeader, req.body, reply);
    if (!body) return;
    return { lider: (await work.people.requests.choose(user(req), body.lider))?.id ?? null };
  });

  /** El líder confirma o quita a quien lo eligió. */
  app.put("/api/me/team/:id", perMinute(60), async (req, reply) => {
    const body = parse(Schemas.myTeam, req.body, reply);
    if (!body) return;
    await work.people.requests.confirm(user(req), (req.params as { id: string }).id, body.esDeMiEquipo);
    return { ok: true };
  });

  // ---- datos de la persona
  /**
   * Escrituras inciertas sin conciliar (Ripor, Azure, Google Chat; un registro dañado cuenta como una): mientras haya
   * alguna, "Borrar mis datos" no borra nada (incertidumbre = parar).
   */
  const pendingWrites = async (req: FastifyRequest) => {
    const w = await uncertainWrites(ws(req).linkyDir);
    return w.ripor + w.azure + w.chat + (await google.sheets.uncertain(user(req).id));
  };

  app.get("/api/me/data", perMinute(30), async (req) => ({ uncertain: await pendingWrites(req) }));

  app.delete("/api/me/data", perMinute(5), async (req, reply) => {
    const u = user(req);
    const uncertain = await pendingWrites(req);
    if (uncertain) {
      await store.audit(u.id, "data.delete.blocked", `${uncertain} escrituras inciertas`);
      return bad(reply, MSG.deleteUncertain(uncertain), 409, { code: "uncertain" });
    }
    await jobs.stopAll(u.id);
    const removed = await store.deleteUserData(u.id);
    await files.removeAll(u.id);
    // Espacio de Linky en disco: completo si es de la web; de la dueña en modo single, solo lo que guarda la web.
    const space = await workspaces.wipe(u);
    connectors.forget(u);
    hours.invalidate(u.id);
    const where = space === "space" ? "espacio de Linky borrado" : "archivos de la web borrados";
    await store.audit(u.id, "data.deleted", `${removed.conversations} conversaciones, ${removed.memories} recuerdos y fragmentos, ${removed.files} archivos; ${where}`);
    return { ok: true, ...removed, space };
  });

  // ---- memoria (lo que Linky recuerda de la persona; visible y borrable por ella)
  app.get("/api/memory", async (req) => {
    const u = user(req);
    return {
      // ignorado: quiere cambiar quién es Linky o sus reglas, así que no se usa; la persona decide si lo borra.
      facts: (await store.memories(u.id, "fact", 500)).map((m) => ({ id: m.id, text: m.text, createdAt: m.createdAt, ...(uso.ignorado(m.text) ? { ignorado: true } : {}) })),
      chunks: await store.countMemories(u.id, "chunk"),
      semantic: deps.memory.semantic,
    };
  });

  app.post("/api/memory", perMinute(30), async (req, reply) => {
    const body = parse(memorySchema, req.body, reply);
    if (!body) return;
    if (!(await uso.guardable(user(req).id, body.text))) return bad(reply, MSG.memoryIdentity, 422);
    const r = await deps.memory.remember(user(req).id, body.text);
    if (!r.ok) return bad(reply, r.reason === "secreto" ? MSG.memorySecret : MSG.memoryEmpty);
    return { ok: true, id: r.id, duplicate: Boolean(r.duplicate) };
  });

  app.delete<{ Params: { id: string } }>("/api/memory/:id", async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    if (!id) return;
    if (!(await store.deleteMemory(user(req).id, id))) return bad(reply, MSG.memoryNotFound, 404);
    return { ok: true };
  });

  app.delete("/api/memory", perMinute(5), async (req) => {
    const n = await store.deleteMemories(user(req).id, "fact");
    await store.audit(user(req).id, "memory.deleted", String(n));
    return { ok: true, deleted: n };
  });

  // ---- conversaciones
  app.get("/api/conversations", async (req): Promise<ConversationSummary[]> => {
    const working = new Set(jobs.working(user(req).id));
    return (await store.listConversations(user(req).id)).map((c) => (working.has(c.id) ? { ...c, working: true } : c));
  });

  /** Ids de los chats que están trabajando: la barra lateral lo consulta mientras haya alguno (no toca la base). */
  app.get("/api/chat/working", async (req) => ({ ids: jobs.working(user(req).id) }));

  app.get<{ Params: { id: string } }>("/api/conversations/:id", async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    if (!id) return;
    const c = await store.conversation(user(req).id, id);
    if (!c) return bad(reply, MSG.conversationNotFound, 404);
    const working = jobs.isWorking(user(req).id, id);
    const messages = jobs.transcript(user(req).id, id) ?? c.transcript;
    // Sin turno corriendo, una respuesta «en curso» quedó de un turno cortado: se muestra como detenida.
    if (!working) closeInterrupted(messages, true);
    return { id, title: c.title, updatedAt: c.updatedAt, working, messages };
  });

  /** Volver a un chat: la conversación como va y, si sigue trabajando, lo que falta en vivo. */
  app.get<{ Params: { id: string } }>("/api/conversations/:id/stream", async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    if (!id) return;
    const u = user(req);
    if (!(await store.conversation(u.id, id))) return bad(reply, MSG.conversationNotFound, 404);
    await streamEvents(reply, async (send) => {
      const w = await jobs.follow(u.id, id, send);
      if (w) return w;
      const c = await store.conversation(u.id, id);
      if (c) {
        closeInterrupted(c.transcript, true);
        send({ type: "snapshot", messages: c.transcript });
      }
      send({ type: "done" });
      return null;
    });
  });

  app.post<{ Params: { id: string } }>("/api/conversations/:id/stop", async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    if (!id) return;
    if (!(await store.conversation(user(req).id, id))) return bad(reply, MSG.conversationNotFound, 404);
    return { ok: true, stopped: await jobs.stop(user(req).id, id) };
  });

  app.patch<{ Params: { id: string }; Body: unknown }>("/api/conversations/:id", async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    if (!id) return;
    const body = parse(Schemas.rename, req.body, reply);
    if (!body) return;
    if (!(await store.renameConversation(user(req).id, id, body.title))) return bad(reply, MSG.conversationNotFound, 404);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>("/api/conversations/:id", async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    if (!id) return;
    const u = user(req);
    if (await store.conversation(u.id, id)) await jobs.stop(u.id, id, "deleted");
    const used = await store.conversationFiles(u.id, id);
    if (!(await store.deleteConversation(u.id, id))) return bad(reply, MSG.conversationNotFound, 404);
    // Los adjuntos que solo usaba esta conversación se borran con ella (registro y archivo cifrado).
    await files.releaseConversationFiles(u.id, used);
    return { ok: true };
  });

  // ---- chat (SSE)
  app.post("/api/chat", perMinute(40), async (req, reply) => {
    const body = parse(Schemas.chat, req.body, reply);
    if (!body) return;
    const u = user(req);
    let conversationId = body.conversationId;
    let title = NEW_TITLE;
    const attachments: Attachment[] = [];
    if (body.kind === "message") {
      for (const fid of body.attachmentIds) {
        const f = await store.file(u.id, fid);
        if (!f) return bad(reply, MSG.fileNotFound, 404);
        attachments.push({ id: f.id, name: f.name, mediaType: f.mediaType, kind: f.kind as FileKind, size: f.size });
      }
      if (attachments.filter((a) => a.kind === "video").length > VIDEO.perMessage) return bad(reply, MSG.tooManyVideos);
      if (conversationId) {
        const c = await store.conversation(u.id, conversationId);
        if (!c) return bad(reply, MSG.conversationNotFound, 404);
        title = c.title;
      }
      jobs.assertRoom(u.id, conversationId);
      conversationId ??= await store.createConversation(u.id, NEW_TITLE);
      // La conversación usa estos adjuntos: dejan de ser huérfanos y se borran con ella.
      if (attachments.length) await store.linkFiles(u.id, conversationId, attachments.map((a) => a.id));
    } else if (!(await store.conversation(u.id, body.conversationId))) {
      return bad(reply, MSG.conversationNotFound, 404);
    }
    const id = conversationId!;
    const turn: TurnInput = body.kind === "message" ? { kind: "message", text: body.text, attachments } : { kind: "approval", approvalId: body.approvalId, approve: body.approve };
    let send: Listener = () => undefined;
    let w: Watch;
    try {
      w = jobs.start(
        u.id,
        id,
        async (emit, signal, live) => {
          try {
            await runTurn({ ...deps, hours, work, sheets }, u, id, turn, emit, signal, live);
            // Una escritura aprobada (Ripor o Azure) puede dejar el día al día: el recordatorio se revisa ya.
            if (turn.kind === "approval" && turn.approve) void reminders.check(u).catch(() => undefined);
          } catch (e) {
            if (!isExpected(e)) req.log.error(e);
            emit({ type: "error", message: isExpected(e) ? e.message : MSG.internal });
            emit({ type: "done" });
          }
        },
        (e) => send(e),
      );
    } catch (e) {
      // Dos envíos a la vez llenaron el cupo: no queda una conversación vacía.
      if (!body.conversationId) await store.deleteConversation(u.id, id);
      throw e;
    }
    // En el mismo paso en que arranca: no se pierde ningún evento.
    await streamEvents(reply, (s) => {
      send = s;
      if (body.kind === "message") s({ type: "conversation", id, title });
      return w;
    });
  });

  // ---- fotos de evidencia en la tarjeta de permiso de una Task: quitarla, pasarla a otra o agregar una
  app.post<{ Params: { id: string }; Body: unknown }>("/api/approvals/:id/evidence", perMinute(60), async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    if (!id) return;
    const body = parse(Schemas.evidenceEdit, req.body, reply);
    if (!body) return;
    const u = user(req);
    // Con un turno en curso en esa conversación no se toca: guardaría encima de lo que el turno va escribiendo.
    const row = await store.approval(u.id, id);
    if (row && jobs.isWorking(u.id, row.conversationId)) return bad(reply, MSG.busyConversation, 409);
    return { parts: await editEvidence(deps, u, id, body) };
  });

  // ---- archivos
  app.post("/api/files", perMinute(60), async (req, reply) => {
    const t0 = Date.now();
    const part = await req.file({ limits: { fileSize: config.maxUploadBytes, files: 1 } });
    if (!part) return bad(reply, MSG.fileMissing);
    const bytes = await part.toBuffer();
    if (part.file.truncated) return bad(reply, MSG.fileTooBig(maxMb), 413);
    // Formato, tamaño o cuota: mensaje para la persona. Cualquier otro error (disco, base) sale como MSG.internal.
    const row = await files.save(user(req).id, part.filename, bytes);
    const ms = Date.now() - t0;
    // Diagnóstico sin datos de la persona: solo tamaño, tipo y tiempo.
    (ms > 5_000 ? req.log.warn : req.log.info).call(req.log, { upload: { bytes: bytes.length, type: row.mediaType, ms } }, "adjunto recibido");
    return { id: row.id, name: row.name, mediaType: row.mediaType, kind: row.kind as FileKind, size: row.size, ...(row.note ? { note: row.note } : {}) } satisfies Attachment;
  });

  // Cuánto puede durar un video. La interfaz lo pregunta al elegir el archivo: si el admin lo cambió hace un momento, ya rige.
  app.get("/api/files/video-limit", async () => ({ seconds: await files.videoSeconds() }));

  app.get<{ Params: { id: string }; Querystring: { download?: string } }>("/api/files/:id", async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    if (!id) return;
    const f = await files.read(user(req).id, id);
    if (!f) return bad(reply, MSG.fileNotFound, 404);
    const disposition = req.query.download === "1" ? "attachment" : "inline";
    // Un SVG se muestra escrito de nuevo solo con lo que dibuja; la descarga es el archivo tal como llegó.
    const drawn = disposition === "inline" && f.row.mediaType === "image/svg+xml" ? await files.view(user(req).id, id, "m0") : undefined;
    if (drawn === null) return bad(reply, MSG.fileOpen, 415);
    // Una página nunca se interpreta en la dirección de Linky: a la vista va como texto (la página se ve en su marco aislado).
    const type = disposition === "inline" && /^text\/html/i.test(f.row.mediaType) ? "text/plain; charset=utf-8" : f.row.mediaType;
    return reply
      .header("Content-Type", type)
      .header("Content-Disposition", `${disposition}; filename*=UTF-8''${encodeURIComponent(f.row.name)}`)
      .header("Cache-Control", "private, no-store")
      .header("X-Content-Type-Options", "nosniff")
      // Un adjunto nunca ejecuta nada (SVG con scripts, PDF con JS, etc.).
      .header("Content-Security-Policy", "default-src 'none'; img-src 'self' data: blob:; style-src 'unsafe-inline'; sandbox")
      .header("Cross-Origin-Resource-Policy", "same-origin")
      .send(drawn ? Buffer.from(drawn.bytes) : f.bytes);
  });

  app.get<{ Params: { id: string } }>("/api/files/:id/preview", async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    if (!id) return;
    const p = await files.preview(user(req).id, id).catch(() => ({ kind: "unsupported" as const, reason: MSG.filePreview }));
    if (!p) return bad(reply, MSG.fileNotFound, 404);
    return p;
  });

  registerPageRoutes(app, { files, user });

  // Vista fiel por partes: cada una en JSON ya comprimido o una imagen de adentro del archivo. Nunca HTML.
  app.get<{ Params: { id: string; part: string } }>("/api/files/:id/view/:part", async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    if (!id) return;
    const p = /^(\d{1,5}|end|m\d{1,5}|r\d{1,4}\.\d{1,5})$/.test(req.params.part) ? await files.view(user(req).id, id, req.params.part) : null;
    if (!p) return bad(reply, MSG.fileNotFound, 404);
    const zipped = p.gzip && /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""));
    if (zipped) reply.header("Content-Encoding", "gzip");
    return reply
      .header("Content-Type", p.type)
      .header("Cache-Control", "private, no-store")
      .header("Vary", "Accept-Encoding")
      .header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
      .send(p.gzip && !zipped ? gunzipSync(p.bytes) : Buffer.from(p.bytes.buffer, p.bytes.byteOffset, p.bytes.byteLength));
  });
  app.get<{ Params: { id: string }; Querystring: { q?: string } }>("/api/files/:id/find", perMinute(120), async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    if (!id) return;
    const r = await files.findIn(user(req).id, id, String(req.query.q ?? "").slice(0, 200));
    return r ?? bad(reply, MSG.fileNotFound, 404);
  });

  app.get<{ Params: { id: string } }>("/api/files/:id/versions", async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    if (!id) return;
    return { versions: await files.versions(user(req).id, id) };
  });

  /** Un documento de Linky en otro formato, solo para descargar: un diagrama como SVG o PDF, por ejemplo. */
  app.get<{ Params: { id: string; format: string } }>("/api/files/:id/as/:format", perMinute(60), async (req, reply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    if (!id) return;
    const { format } = req.params;
    if (!(DOC_FORMATS as readonly string[]).includes(format)) return bad(reply, MSG.fileNotFound, 404);
    const f = await exportDocument(files, user(req), id, format as DocFormat);
    if (!f) return bad(reply, MSG.fileNotFound, 404);
    return reply
      .header("Content-Type", f.mediaType)
      .header("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`)
      .header("Cache-Control", "private, no-store")
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Security-Policy", "default-src 'none'; img-src 'self' data: blob:; style-src 'unsafe-inline'; sandbox")
      .header("Cross-Origin-Resource-Policy", "same-origin")
      .send(f.bytes);
  });

  // ---- dictado
  /**
   * Un trozo de dictado por petición (la interfaz corta el audio en las pausas). El audio vive solo en memoria y no se
   * registra; `context` (lo último dictado, opcional y acotado) ayuda a continuar la frase.
   */
  app.post("/api/transcribe", perMinute(30), async (req, reply) => {
    if ((ai.dictation ?? (ai.transcriber ? "server" : "browser")) !== "server") return bad(reply, MSG.sttOff, 501);
    const part = await req.file({ limits: { fileSize: LIMITS.audioMb * 1024 * 1024, files: 1, fields: 1, fieldSize: 2048 } });
    if (!part) return bad(reply, MSG.audioInvalid);
    const bytes = await part.toBuffer();
    const audioType = part.file.truncated ? null : sniffAudio(bytes);
    if (!audioType) return bad(reply, MSG.audioInvalid, 415);
    if (sniff(bytes, "dictado")?.kind !== "audio") return bad(reply, MSG.videoDictation, 415);
    // Lo que dura, medido aquí: el tope de lo que se transcribe y lo que cuenta en el consumo del día.
    const seconds = quickSeconds(bytes) ?? (await files.measureAudio(bytes));
    if (seconds === null) return bad(reply, MSG.audioInvalid, 415);
    const max = await files.transcribeLimit();
    if (tooLong(seconds, max)) return bad(reply, MSG.transcribeLong(max), 413);
    const field = part.fields.context;
    const context = field && !Array.isArray(field) && field.type === "field" ? field.value : "";
    // Si la persona cancela (cierra la petición), se deja de transcribir.
    const gone = new AbortController();
    reply.raw.once("close", () => reply.raw.writableFinished || gone.abort());
    const signal = AbortSignal.any([gone.signal, AbortSignal.timeout(30_000)]);
    // Con el hub: el mejor transcriptor conectado y, si falla, el siguiente (anota el uso de la persona).
    try {
      const text = ai.transcribe
        ? await ai.transcribe(user(req).id, bytes, audioType, String(context ?? ""), signal, seconds)
        : (await transcribe({ model: ai.transcriber!, audio: bytes, providerOptions: { openai: transcriptionOptions(String(context ?? "")) }, abortSignal: signal })).text;
      return { text: cleanTranscript(text) };
    } catch (e) {
      if (isExpected(e)) return bad(reply, e.message, e.statusCode, e.statusCode === 429 ? { code: STT_CODE.daily } : {});
      // El error del transcriptor trae su propio estado (un 401 de su llave): no es la sesión de la persona ni su audio.
      if (!gone.signal.aborted) req.log.error(e);
      return bad(reply, MSG.sttProvider, 502, { code: STT_CODE.provider });
    }
  });

  // ---- conectores
  app.get<{ Querystring: { force?: string } }>("/api/connectors", perMinute(30), async (req) => connectors.status(user(req), ws(req), req.query.force === "1"));

  // Uno por uno: el panel muestra cada conector apenas responde y refresca solo el que cambió.
  app.get("/api/connectors/avisos", perMinute(30), async (req) => connectors.notices(user(req), ws(req)));
  app.get<{ Params: { id: string }; Querystring: { force?: string } }>("/api/connectors/:id", perMinute(120), async (req, reply) => {
    const id = parse(Schemas.connectorId, req.params.id, reply);
    if (!id) return;
    const c = await connectors.one(user(req), ws(req), id, req.query.force === "1");
    return id === "github" ? { ...c, githubDevice: Boolean(await githubClient()) } : c;
  });

  // La organización del área, ya llena en el conector de Azure (la persona solo pega su token): la de la instalación
  // (LINKY_AZURE_ORG) o la principal del owner o, sin ella, la de un admin. Es la dirección, no una credencial.
  app.get("/api/connectors/azure/org", perMinute(30), async () => {
    if (config.azureOrg) return { organizationUrl: config.azureOrg };
    const users = (await store.listUsers()).filter((u) => !u.disabledAt && isAdmin(u)).sort((a, b) => Number(b.role === "owner") - Number(a.role === "owner") || a.createdAt - b.createdAt);
    for (const u of users) {
      const primary = (await loadAzureOrgs(workspaces.forUser(u).linkyDir).catch(() => null))?.primary;
      if (primary) return { organizationUrl: primary };
    }
    return { organizationUrl: null };
  });

  app.post("/api/connectors/azure", perMinute(10), async (req, reply) => {
    const body = parse(Schemas.azureConnect, req.body, reply);
    if (!body) return;
    const r = await connectors.connectAzure(user(req), ws(req), body);
    hours.invalidate(user(req).id);
    await store.audit(user(req).id, "connector.azure.connect", r.ok ? "ok" : "error");
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    const who = (r.json as { user?: string | { displayName?: string } } | null)?.user;
    const name = typeof who === "string" ? who : who?.displayName;
    if (name && !user(req).name) await store.updateUser(user(req).id, { name });
    // «Puedo crear HU» que su líder o un admin dejó pendiente: se comprueba ya con su token (sin hacerla esperar).
    if (user(req).huProjects?.some((g) => g.estado === "pendiente")) void checkPending(store, ws(req), user(req)).catch(() => undefined);
    return { ok: true, user: name ?? null };
  });

  app.post("/api/connectors/azure/disconnect", perMinute(10), async (req, reply) => {
    const body = parse(Schemas.azureDisconnect, req.body, reply);
    if (!body) return;
    const r = await connectors.disconnectAzure(user(req), ws(req), body.organizationUrl);
    hours.invalidate(user(req).id);
    await store.audit(user(req).id, "connector.azure.disconnect", r.ok ? "ok" : "error");
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    return { ok: true };
  });

  app.post("/api/connectors/azure/primary", perMinute(10), async (req, reply) => {
    const body = parse(Schemas.azureDisconnect, req.body, reply);
    if (!body) return;
    const r = await connectors.setAzurePrimary(user(req), ws(req), body.organizationUrl);
    hours.invalidate(user(req).id);
    await store.audit(user(req).id, "connector.azure.primary", r.ok ? "ok" : "error");
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    return { ok: true };
  });

  // Sin ventana (sirven también en el servidor del área): la sesión de Ripor pegada y la dirección iCal de Calendar.
  app.post("/api/connectors/ripor/session", perMinute(10), async (req, reply) => {
    const body = parse(Schemas.riporSession, req.body, reply);
    if (!body) return;
    const r = await connectors.connectRipor(user(req), ws(req), body.session);
    hours.invalidate(user(req).id);
    await store.audit(user(req).id, "connector.ripor.connect", r.ok ? "ok" : "error");
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    return { ok: true };
  });

  app.post("/api/connectors/calendar", perMinute(10), async (req, reply) => {
    const body = parse(Schemas.calendarIcal, req.body, reply);
    if (!body) return;
    const r = await connectors.connectCalendar(user(req), ws(req), body.address);
    await store.audit(user(req).id, "connector.calendar.connect", r.ok ? "ok" : "error");
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    return { ok: true };
  });

  app.post("/api/connectors/calendar/disconnect", perMinute(10), async (req, reply) => {
    const r = await connectors.disconnectCalendar(user(req), ws(req));
    await store.audit(user(req).id, "connector.calendar.disconnect", r.ok ? "ok" : "error");
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    return { ok: true };
  });

  // Otra cuenta de Google, solo lectura: en su ventana (solo en el equipo de la persona) o por la dirección iCal de su calendario. «Continuar
  // con Google» para otra cuenta va por las rutas de google.ts. Ninguna de estas toca la cuenta principal.
  app.post("/api/connectors/google/extra/login", perMinute(10), async (req, reply) => {
    const body = parse(Schemas.googleExtra, req.body, reply);
    if (!body) return;
    if (!windowLogin(user(req))) return bad(reply, MSG.noInteractiveLogin, 409);
    const r = await connectors.loginExtra(user(req), ws(req), body.email);
    await store.audit(user(req).id, "connector.google-extra.connect", r.ok ? "ok" : "error");
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    return { ok: true };
  });

  app.post("/api/connectors/google/extra/calendar", perMinute(10), async (req, reply) => {
    const body = parse(Schemas.calendarIcal, req.body, reply);
    if (!body) return;
    const r = await connectors.connectExtraCalendar(user(req), ws(req), body.address);
    await store.audit(user(req).id, "connector.google-extra.connect", r.ok ? "ok" : "error");
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    return { ok: true, account: String((r.json as { cuenta?: string } | null)?.cuenta ?? "") };
  });

  app.post("/api/connectors/google/extra/disconnect", perMinute(10), async (req, reply) => {
    const body = parse(Schemas.googleExtra, req.body, reply);
    if (!body) return;
    const r = await connectors.disconnectExtra(user(req), ws(req), body.email);
    await store.audit(user(req).id, "connector.google-extra.disconnect", r.ok ? "ok" : "error");
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    return { ok: true };
  });

  app.post<{ Params: { which: string; action: string } }>("/api/connectors/:which/:action", perMinute(10), async (req, reply) => {
    const which = parse(Schemas.loginTarget, req.params.which, reply);
    if (!which) return;
    const action = parse(Schemas.loginAction, req.params.action, reply);
    if (!action) return;
    if (action === "login" && !windowLogin(user(req))) return bad(reply, MSG.noInteractiveLogin, 409);
    let r;
    if (action === "login") r = await connectors.login(user(req), ws(req), which);
    else r = await connectors.logout(user(req), ws(req), which);
    await store.audit(user(req).id, `connector.${which}.${action}`, r.ok ? "ok" : "error");
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    return { ok: true };
  });

  // Repositorios: de Azure Repos con el token de la persona; nunca carpetas del equipo donde corre el servidor.
  app.get("/api/connectors/dev/repos", perMinute(30), async (req) => {
    const r = await connectors.devRepos(ws(req));
    return { ok: r.ok, data: r.json ?? null };
  });

  app.post("/api/connectors/dev/azure", perMinute(6), async (req, reply) => {
    const r = await connectors.devAzureFind(user(req), ws(req));
    await store.audit(user(req).id, "connector.dev.azure", r.ok ? "ok" : "error");
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    return { ok: true, data: r.json ?? null };
  });

  app.get("/api/connectors/dev/azure/all", perMinute(10), async (req, reply) => {
    const r = await connectors.devAzureAll(ws(req));
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    return { ok: true, data: r.json ?? null };
  });

  app.post("/api/connectors/dev/add", perMinute(30), async (req, reply) => {
    const body = parse(Schemas.devAdd, req.body, reply);
    if (!body) return;
    const r = await connectors.devAdd(user(req), ws(req), body.repo);
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    return { ok: true, data: r.json ?? null };
  });

  app.post("/api/connectors/dev/remove", perMinute(30), async (req, reply) => {
    const body = parse(Schemas.devRemove, req.body, reply);
    if (!body) return;
    const r = await connectors.devRemove(user(req), ws(req), body.repo);
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    return { ok: true };
  });

  app.get("/api/connectors/dev/evidence", perMinute(30), async (req, reply) => {
    const r = await connectors.devEvidence(user(req), ws(req));
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    return { ok: true, data: r.json ?? null };
  });

  app.post("/api/connectors/dev/evidence", perMinute(30), async (req, reply) => {
    const body = parse(Schemas.devEvidence, req.body, reply);
    if (!body) return;
    const r = await connectors.devEvidence(user(req), ws(req), body);
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    return { ok: true, data: r.json ?? null };
  });

  app.post("/api/connectors/dev/disconnect", perMinute(10), async (req, reply) => {
    const r = await connectors.devDisconnect(user(req), ws(req));
    await store.audit(user(req).id, "connector.dev.disconnect", r.ok ? "ok" : "error");
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    return { ok: true };
  });

  // ---- GitHub: «Conectar con GitHub» (código de la aplicación de Linky) o un token. Solo lectura.
  const githubClient = async (url?: string) => (url ? githubClientId(githubHost(url)) : githubClientId());
  app.post("/api/connectors/github", perMinute(10), async (req, reply) => {
    const body = parse(Schemas.githubToken, req.body, reply);
    if (!body) return;
    const r = await connectors.connectGitHubToken(user(req), ws(req), body);
    hours.invalidate(user(req).id);
    await store.audit(user(req).id, "connector.github.connect", r.ok ? "ok" : "error");
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    return { ok: true, account: (r.json as { cuenta?: string } | null)?.cuenta ?? null };
  });
  app.post("/api/connectors/github/device", perMinute(10), async (req, reply): Promise<GitHubDeviceStart | undefined> => {
    const body = parse(Schemas.githubDevice, req.body, reply);
    if (!body) return;
    const clientId = await githubClient(body.url);
    if (!clientId) return bad(reply, body.url ? MSG.githubEnterpriseToken : MSG.githubNoDevice, 409);
    const r = await connectors.githubDeviceStart(ws(req), body, clientId);
    const j = r.json as { codigo?: string; enlace?: string; intervalo?: number; venceEn?: number } | null;
    if (!r.ok || !j?.codigo) return bad(reply, cliError(r.text), 422);
    return { code: j.codigo, url: j.enlace!, interval: j.intervalo ?? 5, expiresIn: j.venceEn ?? 900 };
  });
  app.post("/api/connectors/github/device/check", perMinute(30), async (req, reply): Promise<GitHubDeviceCheck | undefined> => {
    const body = parse(Schemas.githubDevice, req.body, reply);
    if (!body) return;
    const clientId = await githubClient(body.url);
    if (!clientId) return bad(reply, body.url ? MSG.githubEnterpriseToken : MSG.githubNoDevice, 409);
    const r = await connectors.githubDeviceCheck(user(req), ws(req), body.url, clientId);
    const j = r.json as { estado?: string; intervalo?: number; cuenta?: string } | null;
    if (!r.ok || !j?.estado) return bad(reply, cliError(r.text), 422);
    if (j.estado === "conectado") {
      hours.invalidate(user(req).id);
      await store.audit(user(req).id, "connector.github.connect", "ok");
      return { state: "connected", account: j.cuenta ?? "" };
    }
    return { state: "waiting", interval: j.intervalo ?? 5 };
  });
  app.post("/api/connectors/github/disconnect", perMinute(10), async (req, reply) => {
    const body = parse(Schemas.githubAccount, req.body, reply);
    if (!body) return;
    const r = await connectors.disconnectGitHub(user(req), ws(req), body.login, body.host);
    hours.invalidate(user(req).id);
    await store.audit(user(req).id, "connector.github.disconnect", r.ok ? "ok" : "error");
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    return { ok: true };
  });
  app.get("/api/connectors/github/emails", perMinute(30), async (req, reply) => {
    const r = await connectors.githubEmails(ws(req));
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    const list = (r.json as { cuentas?: Array<{ cuenta: string; servidor: string; correos: string[]; correosAgregados: string[] }> } | null)?.cuentas ?? [];
    return { accounts: list.map((a) => ({ login: a.cuenta, host: a.servidor, emails: a.correos.filter((e) => !/@users\.noreply\./.test(e)), extra: a.correosAgregados })) };
  });
  app.post("/api/connectors/github/emails", perMinute(30), async (req, reply) => {
    const body = parse(Schemas.githubEmail, req.body, reply);
    if (!body) return;
    const r = await connectors.githubEmail(user(req), ws(req), body);
    hours.invalidate(user(req).id);
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    return { ok: true };
  });
  registerGoogleRoutes(app, { config, store, workspaces, connectors });

  // ---- lo que Linky deduce de la persona, para verlo y corregirlo en cada conector
  registerProfileRoutes(app, { store, workspaces, connectors });

  // ---- recordatorios del registro diario
  registerReminderRoutes(app, { store, reminders });

  // ---- personas (solo admin)
  registerAdminRoutes(app, { store, passwordParams: deps.passwordParams, onDisabled: (id) => (work.live.drop(id), jobs.stopAll(id, "stop")) });
  registerWorkRoutes(app, work);
  registerAzureRoutes(app, { store, workspaces, requests: work.people.requests, uso });
  registerReportRoutes(app, { store, workspaces, hours, tenancy: config.tenancy });
  review.register(app);
  areaChat.register(app, {
    nameOf: () => work.automations.names(),
    // Google vuelve a la dirección por la que entró la persona (la pública, la IP o un túnel en localhost), si es de Linky.
    originOf: (req) => (typeof req.headers.origin === "string" && config.origins.has(req.headers.origin) ? req.headers.origin : new URL(config.publicUrl).origin),
  });
  registerIncorporationRoutes(app, { store, incorporation: deps.incorporation ?? createIncorporation(connectorsSource(connectors, workspaces)) });
  registerPlatformRoutes(app, platform);
  registerAiRoutes(app, { store, hub: ai });
  registerUsoRoutes(app, { store, config, uso });
  return { jobs, work, reminders, google, keepRipor };
}
