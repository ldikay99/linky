/**
 * Mensajes entre personas, automatizaciones y avisos en la base (migraciones 0014, 0020, 0022 y 0024). El mismo SQL sirve en los dos motores:
 * cada operación es una sola sentencia y las fechas van como epoch en ms. Todo entra y sale en claro por aquí y se guarda
 * cifrado con la clave de su dueña (en un mensaje, la de quien lo escribe). Una automatización o plantilla del modelo
 * anterior se lee ya en pasos y con su grafo (`upgradeStored`) y `upgradeWork` la reescribe así en la base (columna `modelo`: 1 el
 * anterior, 2 en pasos, 3 en pasos con su grafo para el lienzo).
 */
import { randomUUID } from "node:crypto";
import type { Flow, GooglePlan } from "../work/google.js";
import type { AzureRow } from "../../shared/protocol.js";
import { upgradeStored, type AutomationInput, type AutomationRun, type NodeResult, type NoticeKind, type NoticeLink, type RunStatus, type Automation } from "../../shared/work.js";
import type { KeyRing } from "../security/crypto.js";
import { readable, readableOne } from "./unreadable.js";

export type MessageBody = { text: string; items: number[]; requestId?: string };
export type MessageRow = MessageBody & { id: string; fromUser: string; toUser: string; auto: boolean; createdAt: number; readAt: number | null };
export type ThreadRow = { other: string; last: MessageRow; unread: number };

/**
 * `seen`: las HU y Tasks elegidas como estaban al guardar. `estados`: la fase de cada una la última vez que se miró (disparadores
 * «cuando cambie de estado» y «cuando aparezca una nueva»). `fallas`: las Tasks que incumplían cada regla la última vez que se
 * miró («cuando se incumpla una regla»). `sprints`: las fechas de los sprints de su proyecto y cuándo se leyeron («cuando
 * empiece o termine un sprint»). `plantilla`: la plantilla con la que se creó.
 */
export type AutomationBody = AutomationInput & {
  seen: Automation["vistas"];
  /** «Cuando cambie una hoja o un archivo»: los ids de Drive que se miran y la última versión vista de cada uno. */
  archivoIds?: string[];
  carpetaId?: string;
  versiones?: Record<string, string>;
  /** «Cuando llegue un correo»: desde cuándo se mira y los últimos ya vistos. */
  correoDesde?: number;
  correosVistos?: string[];
  estados?: Record<string, Automation["vistas"][number]["fase"]>;
  fallas?: Record<string, number[]>;
  sprints?: Array<{ nombre: string; inicio: string; fin: string }>;
  sprintsAt?: number;
  plantilla?: string;
  /** Huellas de lo ya publicado en Google Chat (no se repite el mismo día). */
  chatEnviados?: string[];
  /** Mensajes del espacio de Google Chat ya vistos (cada uno dispara una sola vez). */
  chatVistos?: string[];
  /** Solicitudes que llegaron por Google Chat: el hilo y quién la pidió (ahí también se le responde). */
  chatSolicitudes?: Record<string, { hilo: string; autor: string }>;
  /** «Leer una fila» con la columna vacía: las filas que ya tomó (cada una corre una vez mientras no cambie). */
  filasTomadas?: string[];
};
export type AutomationRow = { id: string; userId: string; body: AutomationBody; nextRunAt: number | null; createdAt: number };
/** Lo que guarda una ejecución. `file` y `snapshot`: la propuesta que espera permiso. */
export type RunBody = {
  detail: string[];
  why?: string;
  conversationId?: string;
  personId?: string;
  requestId?: string;
  /** Lo pedido son Tasks de una HU que ya existe. */
  tasks?: boolean;
  /** Se le hizo una pregunta a quien pidió. */
  pregunta?: boolean;
  /** Lo pedido son cambios sobre lo que ya existe, o varias cosas a la vez: se cuenta cada una. */
  cambio?: boolean;
  /** Solicitud que espera al líder: por qué no quedará a nombre de quien la pidió (se le dice al crearla). */
  unassigned?: string;
  file?: string;
  snapshot?: string;
  /** Items que van a la papelera de Azure con el mismo permiso, cada uno con su huella. */
  borrar?: Array<{ id: number; snapshot: string }>;
  /** Revisión Azure del equipo: cada mensaje como se publicaría. */
  messages?: Array<{ para: string; texto: string }>;
  /** Un cambio de hoja que espera permiso: su vista previa y su huella. */
  sheet?: { id: string; snapshot: string };
  /** Mensajes de Google Chat que esperan permiso para publicarse: el día (para sus hilos), el espacio y cada mensaje. */
  chat?: { day: string; espacio: string; mensajes: Array<{ para: string; texto: string; hilo?: string; responde?: string; menciones?: string[] }>; /** Sale por la cuenta del área si está. */ cuenta?: boolean };
  /** Pestañas del plan que esperan permiso para crearse: la hoja y, por persona, el nombre. */
  tabs?: { sheet: string; list: Array<{ persona: string; nombre: string }> };
  /** Los permisos que dejó un pedido al asistente en su chat. */
  approvals?: string[];
  /** Lo que sigue después del paso que espera permiso: desde qué paso, con qué HU o Tasks y con los datos del flujo. */
  resume?: { from: number; rows: AzureRow[]; /** El mensaje de Google Chat que disparó el flujo. */ msg?: { id: string; hilo: string; autor: string; correo?: string; texto: string }; flow?: Flow };
  /** Una pestaña copiada de otra que espera permiso. */
  copia?: { hoja: string; modelo: string; nombre: string };
  /** Drive o correo que espera permiso: lo que se hará (ids reales) y su huella. */
  google?: { plan: GooglePlan; hash: string; flow: Flow };
  /** Lo que hizo cada nodo del lienzo (por su id), y los nodos del paso que espera permiso. */
  nodos?: Record<string, NodeResult>;
  esperan?: string[];
  /** Cuántas veces se le recordó que espera permiso, y la última. */
  reminders?: number;
  remindedAt?: number;
};
export type RunRow = { id: string; userId: string; automationId: string; status: RunStatus; body: RunBody; createdAt: number; settledAt: number | null };

/** `run`: la ejecución que espera permiso y se permite desde el aviso. */
export type NoticeBody = { title: string; text: string; link: NoticeLink | null; run?: string };
export type NoticeRow = NoticeBody & { id: string; kind: NoticeKind; createdAt: number; readAt: number | null };

/** Una plantilla propia: lo que se muestra y la automatización que crea. `compartida`: su equipo la ve y la usa. */
export type TemplateBody = { titulo: string; texto: string; icono: string; draft: AutomationInput; compartida: boolean };
export type TemplateRow = { id: string; userId: string; body: TemplateBody; createdAt: number; updatedAt: number };
/** La copia que recibe cada persona del equipo. */
export type TemplateShareBody = Omit<TemplateBody, "compartida">;
export type TemplateShareRow = { id: string; templateId: string; fromUser: string; toUser: string; body: TemplateShareBody };

export interface WorkStore {
  // ---- mensajes (los ven solo quien escribe y quien recibe)
  addMessage(m: MessageBody & { fromUser: string; toUser: string; auto?: boolean }): Promise<MessageRow>;
  /** Del más reciente al más antiguo, anteriores a `before`. */
  messages(userId: string, other: string, opts?: { before?: number; limit?: number }): Promise<MessageRow[]>;
  /** Une un mensaje ya enviado a la solicitud que resultó ser. */
  linkMessage(fromUser: string, id: string, requestId: string): Promise<boolean>;
  /** El último mensaje con cada persona y cuántos faltan por leer. */
  threads(userId: string): Promise<ThreadRow[]>;
  readMessages(userId: string, from: string): Promise<number>;

  // ---- automatizaciones
  addAutomation(userId: string, body: AutomationBody, nextRunAt: number | null): Promise<string>;
  updateAutomation(userId: string, id: string, body: AutomationBody, nextRunAt: number | null): Promise<boolean>;
  automations(userId: string): Promise<AutomationRow[]>;
  automation(userId: string, id: string): Promise<AutomationRow | null>;
  deleteAutomation(userId: string, id: string): Promise<boolean>;
  dueAutomations(userId: string, now: number): Promise<AutomationRow[]>;
  /** Toma una ejecución programada, una sola vez: false si otra pasada ya la tomó o cambió. */
  claimAutomation(userId: string, id: string, expected: number, next: number | null): Promise<boolean>;

  addRun(userId: string, automationId: string, status: RunStatus, body: RunBody): Promise<RunRow>;
  /** Cambia una ejecución solo si sigue en `from`. */
  updateRun(userId: string, id: string, from: RunStatus, status: RunStatus, body: RunBody): Promise<boolean>;
  run(userId: string, id: string): Promise<RunRow | null>;
  /** De la más reciente a la más antigua. */
  runs(userId: string, opts?: { automationId?: string; status?: RunStatus; limit?: number }): Promise<RunRow[]>;

  // ---- plantillas de automatización (las de fábrica no están en la base)
  addTemplate(userId: string, body: TemplateBody): Promise<string>;
  updateTemplate(userId: string, id: string, body: TemplateBody): Promise<boolean>;
  templates(userId: string): Promise<TemplateRow[]>;
  template(userId: string, id: string): Promise<TemplateRow | null>;
  deleteTemplate(userId: string, id: string): Promise<boolean>;
  /** Reemplaza las copias que la persona comparte de una plantilla (vacío: deja de compartirla). */
  setTemplateShares(userId: string, templateId: string, toUsers: string[], body: TemplateShareBody): Promise<void>;
  /** Las que le comparten a la persona, de la más reciente a la más antigua. */
  templateShares(userId: string): Promise<TemplateShareRow[]>;

  /** Reescribe en pasos y con su grafo lo que la persona aún tiene en un modelo anterior. Cuántas filas cambió. */
  upgradeWork(userId: string): Promise<number>;

  // ---- avisos
  addNotice(userId: string, kind: NoticeKind, body: NoticeBody): Promise<NoticeRow>;
  notices(userId: string, limit?: number): Promise<NoticeRow[]>;
  unreadNotices(userId: string): Promise<number>;
  readNotices(userId: string, ids?: string[]): Promise<number>;
}

type Row = Record<string, unknown>;
/** Corre una sentencia con los parámetros como $1, $2… en nombre de una persona. */
export type Run = (userId: string, sql: string, params: unknown[]) => Promise<{ rows: Row[]; count: number }>;

const KEEP_NOTICES = 200;
const KEEP_RUNS = 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export function workStore(run: Run, keys: KeyRing): WorkStore {
  const json = <T>(aad: string) => ({
    seal: (userId: string, id: string, value: T) => keys.sealJson(userId, `${aad}:${id}`, value),
    open: (userId: string, id: string, sealed: unknown) => keys.openJson<T>(userId, `${aad}:${id}`, Buffer.from(sealed as Uint8Array)),
  });
  const message = json<MessageBody>("people-message");
  const automation = json<AutomationBody>("automation");
  const runBody = json<RunBody>("automation-run");
  const notice = json<NoticeBody>("notice");
  const template = json<TemplateBody>("automation-template");
  const templateShare = json<TemplateShareBody>("automation-template-share");
  const toTemplate = (userId: string, r: Row): TemplateRow => {
    const id = String(r.id);
    const body = template.open(userId, id, r.body);
    return { id, userId, body: { ...body, draft: upgradeStored(body.draft) }, createdAt: Number(r.created_at), updatedAt: Number(r.updated_at) };
  };

  const toMessage = (r: Row): MessageRow => {
    const [id, fromUser] = [String(r.id), String(r.from_user)];
    return { id, fromUser, toUser: String(r.to_user), ...message.open(fromUser, id, r.body), auto: Number(r.auto) === 1, createdAt: Number(r.created_at), readAt: num(r.read_at) };
  };
  const toAutomation = (userId: string, r: Row): AutomationRow => {
    const id = String(r.id);
    return { id, userId, body: { ...upgradeStored(automation.open(userId, id, r.body)), activa: Number(r.active) === 1 }, nextRunAt: num(r.next_run_at), createdAt: Number(r.created_at) };
  };
  const toRun = (userId: string, r: Row): RunRow => {
    const id = String(r.id);
    return { id, userId, automationId: String(r.automation_id), status: r.status as RunStatus, body: runBody.open(userId, id, r.body), createdAt: Number(r.created_at), settledAt: num(r.settled_at) };
  };
  const toNotice = (userId: string, r: Row): NoticeRow => {
    const id = String(r.id);
    return { id, kind: r.kind as NoticeKind, ...notice.open(userId, id, r.body), createdAt: Number(r.created_at), readAt: num(r.read_at) };
  };
  // Dos filas en el mismo milisegundo conservan su orden: cada una es posterior a la anterior de este proceso.
  let last = 0;
  const tick = () => (last = Math.max(Date.now(), last + 1));

  return {
    async addMessage(m) {
      const id = randomUUID();
      const at = tick();
      const body: MessageBody = { text: m.text, items: m.items, ...(m.requestId ? { requestId: m.requestId } : {}) };
      await run(m.fromUser, "INSERT INTO people_messages (id, from_user, to_user, body, auto, created_at) VALUES ($1, $2, $3, $4, $5, $6)", [id, m.fromUser, m.toUser, message.seal(m.fromUser, id, body), m.auto ? 1 : 0, at]);
      return { id, fromUser: m.fromUser, toUser: m.toUser, ...body, auto: Boolean(m.auto), createdAt: at, readAt: null };
    },
    async messages(userId, other, { before, limit = 50 } = {}) {
      if (!UUID.test(other)) return [];
      const { rows } = await run(
        userId,
        "SELECT * FROM people_messages WHERE ((from_user = $1 AND to_user = $2) OR (from_user = $2 AND to_user = $1)) AND created_at < $3 ORDER BY created_at DESC LIMIT $4",
        [userId, other, before ?? Number.MAX_SAFE_INTEGER, limit],
      );
      return readable("people_messages", rows, toMessage);
    },
    async linkMessage(fromUser, id, requestId) {
      const r = UUID.test(id) ? (await run(fromUser, "SELECT * FROM people_messages WHERE id = $2 AND from_user = $1", [fromUser, id])).rows[0] : undefined;
      if (!r) return false;
      const { text, items } = toMessage(r);
      return (await run(fromUser, "UPDATE people_messages SET body = $3 WHERE id = $2 AND from_user = $1", [fromUser, id, message.seal(fromUser, id, { text, items, requestId })])).count === 1;
    },
    async threads(userId) {
      const { rows } = await run(
        userId,
        "SELECT m.*, t.other, t.unread FROM (SELECT CASE WHEN from_user = $1 THEN to_user ELSE from_user END AS other, MAX(created_at) AS at, SUM(CASE WHEN to_user = $1 AND read_at IS NULL THEN 1 ELSE 0 END) AS unread FROM people_messages WHERE from_user = $1 OR to_user = $1 GROUP BY 1) t " +
          "JOIN people_messages m ON m.created_at = t.at AND ((m.from_user = $1 AND m.to_user = t.other) OR (m.to_user = $1 AND m.from_user = t.other)) ORDER BY t.at DESC",
        [userId],
      );
      const seen = new Set<string>();
      // Un hilo cuyo último mensaje no abre con la clave actual no aparece (ver unreadable.ts).
      const fresh = rows.filter((r) => !seen.has(String(r.other)) && seen.add(String(r.other)));
      return readable("people_messages", fresh, (r) => ({ other: String(r.other), last: toMessage(r), unread: Number(r.unread) }));
    },
    readMessages: async (userId, from) => (UUID.test(from) ? (await run(userId, "UPDATE people_messages SET read_at = $3 WHERE to_user = $1 AND from_user = $2 AND read_at IS NULL", [userId, from, Date.now()])).count : 0),

    async addAutomation(userId, body, nextRunAt) {
      const id = randomUUID();
      const at = tick();
      await run(userId, "INSERT INTO automations (id, user_id, body, active, next_run_at, created_at, updated_at, modelo) VALUES ($1, $2, $3, $4, $5, $6, $6, 3)", [id, userId, automation.seal(userId, id, body), body.activa ? 1 : 0, nextRunAt, at]);
      return id;
    },
    updateAutomation: async (userId, id, body, nextRunAt) =>
      UUID.test(id) && (await run(userId, "UPDATE automations SET body = $3, active = $4, next_run_at = $5, updated_at = $6, modelo = 3 WHERE id = $2 AND user_id = $1", [userId, id, automation.seal(userId, id, body), body.activa ? 1 : 0, nextRunAt, Date.now()])).count === 1,
    automations: async (userId) => readable("automations", (await run(userId, "SELECT * FROM automations WHERE user_id = $1 ORDER BY created_at DESC", [userId])).rows, (r) => toAutomation(userId, r)),
    async automation(userId, id) {
      if (!UUID.test(id)) return null;
      const r = (await run(userId, "SELECT * FROM automations WHERE user_id = $1 AND id = $2", [userId, id])).rows[0];
      return readableOne("automations", r, (r) => toAutomation(userId, r));
    },
    deleteAutomation: async (userId, id) => UUID.test(id) && (await run(userId, "DELETE FROM automations WHERE user_id = $1 AND id = $2", [userId, id])).count === 1,
    dueAutomations: async (userId, now) =>
      readable("automations", (await run(userId, "SELECT * FROM automations WHERE user_id = $1 AND active = 1 AND next_run_at IS NOT NULL AND next_run_at <= $2 ORDER BY next_run_at", [userId, now])).rows, (r) => toAutomation(userId, r)),
    claimAutomation: async (userId, id, expected, next) =>
      (await run(userId, "UPDATE automations SET next_run_at = $4 WHERE user_id = $1 AND id = $2 AND active = 1 AND next_run_at = $3", [userId, id, expected, next])).count === 1,

    async addRun(userId, automationId, status, body) {
      const id = randomUUID();
      const at = tick();
      const settledAt = status === "corriendo" || status === "espera" ? null : at;
      await run(userId, "INSERT INTO automation_runs (id, user_id, automation_id, status, body, created_at, settled_at) VALUES ($1, $2, $3, $4, $5, $6, $7)", [id, userId, automationId, status, runBody.seal(userId, id, body), at, settledAt]);
      // El historial guarda lo último; lo que espera permiso no se borra solo.
      await run(
        userId,
        "DELETE FROM automation_runs WHERE user_id = $1 AND automation_id = $2 AND status NOT IN ('corriendo', 'espera') AND id NOT IN (SELECT id FROM automation_runs WHERE user_id = $1 AND automation_id = $2 ORDER BY created_at DESC LIMIT $3)",
        [userId, automationId, KEEP_RUNS],
      );
      return { id, userId, automationId, status, body, createdAt: at, settledAt };
    },
    updateRun: async (userId, id, from, status, body) =>
      UUID.test(id) &&
      (await run(userId, "UPDATE automation_runs SET status = $4, body = $5, settled_at = $6 WHERE user_id = $1 AND id = $2 AND status = $3", [
        userId,
        id,
        from,
        status,
        runBody.seal(userId, id, body),
        status === "corriendo" || status === "espera" ? null : Date.now(),
      ])).count === 1,
    async run(userId, id) {
      if (!UUID.test(id)) return null;
      const r = (await run(userId, "SELECT * FROM automation_runs WHERE user_id = $1 AND id = $2", [userId, id])).rows[0];
      return readableOne("automation_runs", r, (r) => toRun(userId, r));
    },
    async runs(userId, { automationId, status, limit = 50 } = {}) {
      if (automationId && !UUID.test(automationId)) return [];
      const params: unknown[] = [userId, limit];
      const where = ["user_id = $1"];
      if (automationId) where.push(`automation_id = $${params.push(automationId)}`);
      if (status) where.push(`status = $${params.push(status)}`);
      return readable("automation_runs", (await run(userId, `SELECT * FROM automation_runs WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT $2`, params)).rows, (r) => toRun(userId, r));
    },

    async addTemplate(userId, body) {
      const id = randomUUID();
      const at = tick();
      await run(userId, "INSERT INTO automation_templates (id, user_id, body, created_at, updated_at, modelo) VALUES ($1, $2, $3, $4, $4, 3)", [id, userId, template.seal(userId, id, body), at]);
      return id;
    },
    updateTemplate: async (userId, id, body) =>
      UUID.test(id) && (await run(userId, "UPDATE automation_templates SET body = $3, updated_at = $4, modelo = 3 WHERE user_id = $1 AND id = $2", [userId, id, template.seal(userId, id, body), Date.now()])).count === 1,
    templates: async (userId) => readable("automation_templates", (await run(userId, "SELECT * FROM automation_templates WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200", [userId])).rows, (r) => toTemplate(userId, r)),
    async template(userId, id) {
      if (!UUID.test(id)) return null;
      const r = (await run(userId, "SELECT * FROM automation_templates WHERE user_id = $1 AND id = $2", [userId, id])).rows[0];
      return readableOne("automation_templates", r, (r) => toTemplate(userId, r));
    },
    deleteTemplate: async (userId, id) => UUID.test(id) && (await run(userId, "DELETE FROM automation_templates WHERE user_id = $1 AND id = $2", [userId, id])).count === 1,
    async setTemplateShares(userId, templateId, toUsers, body) {
      if (!UUID.test(templateId)) return;
      await run(userId, "DELETE FROM automation_template_shares WHERE from_user = $1 AND template_id = $2", [userId, templateId]);
      for (const to of toUsers.filter((u) => UUID.test(u) && u !== userId)) {
        const id = randomUUID();
        await run(userId, "INSERT INTO automation_template_shares (id, template_id, from_user, to_user, body, created_at, modelo) VALUES ($1, $2, $3, $4, $5, $6, 3)", [id, templateId, userId, to, templateShare.seal(userId, id, body), tick()]);
      }
    },
    templateShares: async (userId) =>
      readable("automation_template_shares", (await run(userId, "SELECT * FROM automation_template_shares WHERE to_user = $1 ORDER BY created_at DESC LIMIT 500", [userId])).rows, (r) => ({
        id: String(r.id),
        templateId: String(r.template_id),
        fromUser: String(r.from_user),
        toUser: String(r.to_user),
        body: ((b) => ({ ...b, draft: upgradeStored(b.draft) }))(templateShare.open(String(r.from_user), String(r.id), r.body)),
      })),

    async upgradeWork(userId) {
      let n = 0;
      // Lo que no abre con la clave actual se queda como está (ver unreadable.ts).
      const each = async (sql: string, redo: (r: Row) => Promise<unknown>) => {
        for (const r of (await run(userId, sql, [userId])).rows) {
          try {
            await redo(r);
            n++;
          } catch {
            /* sigue con las demás: se lee igual en pasos al abrirla */
          }
        }
      };
      await each("SELECT * FROM automations WHERE user_id = $1 AND modelo < 3", async (r) => {
        const id = String(r.id);
        await run(userId, "UPDATE automations SET body = $3, modelo = 3 WHERE user_id = $1 AND id = $2 AND modelo < 3", [userId, id, automation.seal(userId, id, upgradeStored(automation.open(userId, id, r.body)))]);
      });
      await each("SELECT * FROM automation_templates WHERE user_id = $1 AND modelo < 3", async (r) => {
        const id = String(r.id);
        const b = template.open(userId, id, r.body);
        await run(userId, "UPDATE automation_templates SET body = $3, modelo = 3 WHERE user_id = $1 AND id = $2 AND modelo < 3", [userId, id, template.seal(userId, id, { ...b, draft: upgradeStored(b.draft) })]);
      });
      // La copia compartida está cifrada con la clave de quien comparte: la reescribe esa persona.
      await each("SELECT * FROM automation_template_shares WHERE from_user = $1 AND modelo < 3", async (r) => {
        const id = String(r.id);
        const b = templateShare.open(userId, id, r.body);
        await run(userId, "UPDATE automation_template_shares SET body = $3, modelo = 3 WHERE from_user = $1 AND id = $2 AND modelo < 3", [userId, id, templateShare.seal(userId, id, { ...b, draft: upgradeStored(b.draft) })]);
      });
      return n;
    },

    async addNotice(userId, kind, body) {
      const id = randomUUID();
      const at = tick();
      await run(userId, "INSERT INTO notices (id, user_id, kind, body, created_at) VALUES ($1, $2, $3, $4, $5)", [id, userId, kind, notice.seal(userId, id, body), at]);
      await run(userId, "DELETE FROM notices WHERE user_id = $1 AND id NOT IN (SELECT id FROM notices WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2)", [userId, KEEP_NOTICES]);
      return { id, kind, ...body, createdAt: at, readAt: null };
    },
    notices: async (userId, limit = 50) => readable("notices", (await run(userId, "SELECT * FROM notices WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2", [userId, limit])).rows, (r) => toNotice(userId, r)),
    unreadNotices: async (userId) => Number((await run(userId, "SELECT COUNT(*) AS n FROM notices WHERE user_id = $1 AND read_at IS NULL", [userId])).rows[0].n),
    async readNotices(userId, ids) {
      const valid = ids?.filter((i) => UUID.test(i));
      if (valid && !valid.length) return 0;
      const list = valid ? ` AND id IN (${valid.map((_, i) => `$${i + 3}`).join(", ")})` : "";
      return (await run(userId, `UPDATE notices SET read_at = $2 WHERE user_id = $1 AND read_at IS NULL${list}`, [userId, Date.now(), ...(valid ?? [])])).count;
    },
  };
}

export const publicRun = (r: RunRow, nameOf: (id: string) => string | undefined): AutomationRun => ({
  id: r.id,
  automatizacion: r.automationId,
  estado: r.status,
  detalle: r.body.detail,
  ...(r.body.why ? { porque: r.body.why } : {}),
  ...(r.body.conversationId ? { conversacion: r.body.conversationId } : {}),
  ...(r.body.personId ? { persona: nameOf(r.body.personId) ?? "Cuenta eliminada" } : {}),
  ...(r.body.messages?.length ? { mensajes: r.body.messages } : {}),
  ...(r.body.nodos ? { nodos: r.body.nodos } : {}),
  creada: r.createdAt,
  resuelta: r.settledAt,
});
