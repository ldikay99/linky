/**
 * Puente de Google en el servidor: un script de Google Apps Script (google/puente) que corre como cada persona. En cada vuelta se
 * le dice qué traer y se recibe lo anterior. Linky decide todo: cambiar cada cuánto se lee algo no obliga a publicar otra vez el
 * script. Hay dos caminos, con las mismas tareas y las mismas garantías:
 * - directo: Google alcanza a Linky. Se conecta con un código de un solo uso y cada vuelta trae la llave de la persona (solo se
 *   guarda la huella).
 * - navegador: no la alcanza. La página del script, junto a Linky en el navegador de la persona, pasa tareas y resultados; aquí
 *   llegan con la sesión normal de esa persona. El código de un solo uso une esa página con quien la abrió.
 *
 * Lo que llega son datos de la persona, nunca instrucciones: se valida con shared/puente.ts y lo que sobra se descarta.
 */
import { randomBytes } from "node:crypto";
import { rm, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { CHAT_AUTHOR_ENV, CHAT_SPACE_ENV, CHAT_WEBHOOK_ENV } from "../../../agent/lib/chat/webhook.js";
import { zonedToUtc } from "../../../agent/lib/calendar/ics.js";
import { BRIDGE_FILE_ENV, BRIDGE_KEY_ENV, sealBridge, type BridgeEvent, type BridgeMail } from "../../../agent/lib/google/bridge.js";
import { todayYmd } from "../../../agent/lib/planning/dates.js";
import { workTimeZone } from "../../../agent/lib/planning/schedule.js";
import { recordSecretAccess } from "../../../agent/lib/security/secretAudit.js";
import { MSG } from "../../shared/messages.js";
import { DriveSchemas, ExcelSchemas, PUENTE, PuenteSchemas, googleCouldReach, type BridgeMode, type BridgeStatus, type BrowserLap, type DriveFile } from "../../shared/puente.js";
import { expected } from "../errors.js";
import type { Workspace } from "../linky/workspace.js";
import { randomToken, safeEqual, sha256 } from "../security/crypto.js";
import type { Store, UserRow } from "../store/db.js";
import type { BridgeBody, GoogleTaskKind, GoogleTaskRow } from "../store/puente.js";

const DAY = 86_400_000;
export const BRIDGE_URL = "google.puente.url";
/** Días del calendario que se mantienen leídos alrededor de hoy (para clasificar reuniones de tres semanas). */
const BACK = 21, AHEAD = 7;
/** Cada cuánto se vuelve a leer lo de hoy: en horas de trabajo, fuera de ellas, y el calendario completo. */
const FRESH_MS = 10 * 60_000, QUIET_FRESH_MS = 60 * 60_000, FULL_MS = 12 * 3600_000;
/** Una lectura que falló no se vuelve a pedir enseguida. */
const RETRY_MS = 5 * 60_000;
/** Tras usar una hoja, el puente se queda atento: pregunta cada pocos segundos, hasta una hora al día por persona. */
const ATTENTIVE_MS = 3 * 60_000, ATTENTIVE_S = 4, ATTENTIVE_LAPS = 900;
/** Fuera de horas de trabajo el puente descansa entre vueltas. */
const QUIET_PAUSE_S = 120;
/** Lo aprobado que Google no recogió a tiempo se vence sin escribirse; lo entregado sin respuesta se revisa (solo lectura). */
const EXPIRE_MS = 15 * 60_000, CHECK_MS = 7 * 60_000, MAX_CHECKS = 8;
/** Vueltas de una persona por minuto. Atento da 15: sobra, y nadie gasta las de otra persona. */
export const LAPS_PER_MINUTE = 90;
/** Errores del script anteriores a cualquier escritura: se sabe que no quedó nada. */
const BEFORE_WRITING = new Set(["limite", "sin_permiso", "excel", "no_abre", "sin_pestana", "ocupada", "desconocida"]);
/** Un Excel de Drive que se está aplicando sin terminar en este tiempo quedó a medias (Linky se detuvo): se marca sin confirmar. */
const EXCEL_STUCK_MS = 30 * 60_000;
/** Tareas del Excel de Drive, de Drive y del correo: van con el tipo de hoja que les toca en la base y su `op` le dice al script qué hacer. */
const EXCEL_OPS = {
  excel_bajar: ExcelSchemas.bajar,
  excel_subir: ExcelSchemas.subir,
  excel_restaurar: ExcelSchemas.restaurar,
  pestana_cambiar: PuenteSchemas.pestana,
  drive_info: DriveSchemas.archivo,
  drive_buscar: DriveSchemas.lista,
  drive_copiar: DriveSchemas.archivo,
  drive_mover: DriveSchemas.archivo,
  drive_renombrar: DriveSchemas.archivo,
  drive_compartir: DriveSchemas.archivo,
  drive_subir: DriveSchemas.archivo,
  drive_carpeta: DriveSchemas.archivo,
  drive_ruta: DriveSchemas.ruta,
  drive_bajar: DriveSchemas.bajar,
  drive_reemplazar: DriveSchemas.archivo,
  correo_enviar: DriveSchemas.enviado,
} as const;
export type ExcelOp = keyof typeof EXCEL_OPS;
/** Qué servicio de Google respondió (o no tuvo permiso) en cada tarea. */
const serviceOf = (op: string | undefined) => (op?.startsWith("correo") ? "Gmail" : op && op !== "pestana_cambiar" ? "Google Drive" : "Hojas de cálculo");
/** Cada cuánto se mira la versión de las hojas y archivos que vigila una automatización: en horas de trabajo y fuera de ellas. */
const FILES_MS = 5 * 60_000, QUIET_FILES_MS = 30 * 60_000;
/** Lo último leído de lo que se vigila: cada archivo y, de cada carpeta, lo que cambió hace poco. */
export type FilesSeen = { at: number; archivos: Map<string, DriveFile | { error: string }>; carpetas: Map<string, DriveFile[] | { error: string }> };
/** Comandos que leen Calendar o Gmail. */
const READERS = new Set(["day", "calendar", "mail", "alerts", "doctor", "azure", "google"]);

type Task = { id: string; tipo: string } & Record<string, unknown>;
export type Reply = { tareas: Task[]; espera?: number; pausa?: number };
/** `waitMs`: espera máxima de lo que se pide en el momento, aparte del descanso que le falte al puente; `lapsPerMinute`: vueltas de una persona por minuto; `clock`: la hora con la que se sabe si es de descanso. */
export type PuenteLimits = { waitMs?: number; lapsPerMinute?: number; clock?: () => number; /** Cada cuánto se mira la versión de lo que vigilan las automatizaciones. */ filesMs?: number };
/** Por el navegador no hay llave: ninguna huella coincide con esto, así que nadie entra por la ruta del script. */
const NO_KEY = "navegador";
export type Puente = ReturnType<typeof createPuente>;

export function createPuente(deps: PuenteLimits & { store: Store; origin: string; onChange?: (u: UserRow) => void; /** Hay algo para Google ya mismo: la página de la persona lo pide sin esperar su turno. */ onNeed?: (userId: string) => void }) {
  const { store } = deps;
  const now = () => Date.now();
  const waitMs = deps.waitMs ?? 75_000;
  const clock = deps.clock ?? now;
  const tz = workTimeZone();
  /** Por persona: lo pedido a Google, lo que hace falta ya, hasta cuándo estar atento y las vueltas del minuto y del día. */
  const asked = new Map<string, Map<string, number>>();
  const wanted = new Map<string, Set<string>>();
  const attentive = new Map<string, { until: number; day: string; laps: number }>();
  const laps = new Map<string, { minute: number; n: number }>();
  const waiting = new Map<string, Set<() => void>>();
  /** Lo pesado (un Excel en base64) no pasa por la base: va en memoria a la tarea que lo lleva y vuelve de la que lo trae. */
  const outbox = new Map<string, Record<string, unknown>>();
  const inbox = new Map<string, string>();
  /** Hojas, archivos y carpetas que vigila alguna automatización de cada persona, y lo último que se leyó de ellos. */
  const watching = new Map<string, { archivos: string[]; carpetas: string[]; asked: number }>();
  const seenFiles = new Map<string, FilesSeen>();

  const today = () => todayYmd(new Date(now()));
  const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
  const start = (ymd: string) => {
    const [y, m, d] = ymd.split("-").map(Number);
    return zonedToUtc(y, m, d, 0, 0, 0, tz);
  };
  const range = (a: string, b: string) => {
    const out: string[] = [];
    for (let d = a; d <= b && out.length < 100; d = addDays(d, 1)) out.push(d);
    return out;
  };
  const of = <K, V>(m: Map<K, V>, k: K, make: () => V) => m.get(k) ?? (m.set(k, make()), m.get(k)!);
  const isStale = (seenAt: number) => now() - seenAt > PUENTE.staleMs;
  const modeOf = (b?: BridgeBody): BridgeMode => b?.modo ?? "directo";
  /** ¿Hay quién responda ahora? Por el navegador, solo con la página de Google junto a Linky. */
  const answers = (row: { seenAt: number; body: BridgeBody }) => (modeOf(row.body) === "navegador" ? now() - row.seenAt < PUENTE.browserGoneMs : !isStale(row.seenAt));
  /** De lunes a viernes, de 6 a 20 horas. */
  const quiet = (at = clock()) => {
    const p = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date(at));
    const hour = Number(p.find((x) => x.type === "hour")?.value);
    return /^S/.test(p.find((x) => x.type === "weekday")?.value ?? "") || hour < 6 || hour >= 20;
  };

  // ---------------------------------------------------------------------------------------------------- espera
  const wake = (userId: string) => waiting.get(userId)?.forEach((f) => f());
  /** Lo que le falta al descanso que empezó en la última vuelta: antes de eso el script no llama. */
  async function restLeft(userId: string): Promise<number> {
    const row = await store.bridge(userId);
    if (row && modeOf(row.body) === "navegador") return 0; // la persona está usando Linky: no hay descanso
    const ago = row ? now() - row.seenAt : Infinity;
    return ago < QUIET_PAUSE_S * 1000 && quiet(clock() - ago) ? QUIET_PAUSE_S * 1000 - ago : 0;
  }
  /** Repite `check` cada vez que llega algo del puente, hasta que dé un valor o se acabe el tiempo. */
  /** `cap`: tope de toda la espera, descanso incluido (el tiempo que le queda a quien pide). */
  async function until<T>(userId: string, check: () => Promise<T | null>, ms?: number, signal?: AbortSignal, cap = Infinity): Promise<T | null> {
    // En descanso se espera a que el puente vuelva, y queda atento desde entonces: no hay que llamar más veces a Google.
    const rest = ms === undefined ? await restLeft(userId) : 0;
    const a = attentive.get(userId);
    if (rest && a) a.until = Math.max(a.until, now() + rest + ATTENTIVE_MS);
    const end = performance.now() + Math.min((ms ?? waitMs) + rest, cap); // un ajuste del reloj del equipo no corta la espera
    for (;;) {
      const v = await check();
      if (v !== null) return v;
      const left = end - performance.now();
      if (left <= 0 || signal?.aborted) return null;
      await new Promise<void>((resolve) => {
        const set = of(waiting, userId, () => new Set());
        const done = () => {
          clearTimeout(t);
          set.delete(done);
          signal?.removeEventListener("abort", done);
          resolve();
        };
        const t = setTimeout(done, Math.min(left, 5_000));
        set.add(done);
        signal?.addEventListener("abort", done, { once: true });
      });
    }
  }
  const beAttentive = (userId: string) => {
    const a = of(attentive, userId, () => ({ until: 0, day: today(), laps: 0 }));
    a.until = now() + ATTENTIVE_MS;
    deps.onNeed?.(userId);
  };

  // -------------------------------------------------------------------------------------------------- conexión
  async function begin(user: UserRow): Promise<{ url: string }> {
    const url = await store.platformSetting(BRIDGE_URL);
    if (!url) throw expected(MSG.bridgeNotReady, 409);
    const code = `${user.id}.${randomToken()}`;
    await store.putConnectCode(user.id, "google", sha256(code), Date.now() + PUENTE.codeMs);
    return { url: `${url}?codigo=${encodeURIComponent(code)}` };
  }

  type Joining = { codigo: string; correo: string; version: number };
  /** Gasta el código y comprueba que el correo de Google sea el de la cuenta de Linky. */
  async function redeem(body: Joining): Promise<{ user: UserRow } | { error: string }> {
    const userId = body.codigo.split(".")[0];
    if (!(await store.takeConnectCode(userId, "google", sha256(body.codigo)))) return { error: MSG.bridgeCode };
    const user = await store.userById(userId);
    if (!user || user.disabledAt) return { error: MSG.bridgeCode };
    if (user.email && body.correo !== user.email.toLowerCase()) {
      await store.audit(userId, "connector.google.bridge", "otra cuenta de Google");
      return { error: MSG.bridgeAccount(body.correo, user.email) };
    }
    return { user };
  }

  /** Directo: el script cambia el código por la llave de la persona. */
  async function exchange(body: Joining): Promise<{ llave: string } | { error: string }> {
    const r = await redeem(body);
    if ("error" in r) return r;
    const { user } = r, userId = user.id;
    const key = `${userId}.${randomToken()}`;
    await store.saveBridge(userId, sha256(key), { cuenta: body.correo, version: body.version, problemas: [] });
    asked.delete(userId);
    await store.audit(userId, "connector.google.bridge", "ok");
    deps.onChange?.(user);
    wake(userId);
    return { llave: key };
  }

  /** Por el navegador: la página de Google que abrió esta persona trae el código que Linky le dio. */
  async function join(user: UserRow, body: Joining): Promise<{ cuenta: string }> {
    if (body.codigo.split(".")[0] !== user.id) throw expected(MSG.bridgeCode, 409);
    const r = await redeem(body);
    if ("error" in r) throw expected(r.error, 409);
    const before = await store.bridge(user.id);
    // Abrir Linky otra vez con la misma cuenta sigue donde iba; lo demás es una conexión nueva.
    if (before && modeOf(before.body) === "navegador" && before.body.cuenta === body.correo) return { cuenta: body.correo };
    await store.saveBridge(user.id, NO_KEY, { cuenta: body.correo, version: body.version, problemas: [], modo: "navegador" });
    asked.delete(user.id);
    await store.audit(user.id, "connector.google.bridge", "ok, por el navegador");
    deps.onChange?.(user);
    return { cuenta: body.correo };
  }

  /** Una vuelta que trae el navegador de la persona. Es dato suyo, no prueba de nada: las hojas conservan todas sus garantías. */
  async function browserLap(user: UserRow, body: unknown): Promise<BrowserLap | null> {
    const p = PuenteSchemas.vueltaNavegador.safeParse(body);
    if (!p.success) throw expected(MSG.invalid, 400);
    const row = await store.bridge(user.id);
    // La página sigue abierta con otra cuenta (otra persona entró a Linky en este navegador) o ya se desconectó.
    if (!row || modeOf(row.body) !== "navegador" || row.body.cuenta !== p.data.correo || (user.email && user.email.toLowerCase() !== p.data.correo)) throw expected(MSG.bridgeCode, 409);
    const back = isStale(row.seenAt);
    const r = await lap({ user, body: row.body }, { version: p.data.version, entregas: p.data.entregas });
    if (back) deps.onChange?.(user);
    return r && { tareas: r.tareas, espera: r.espera ?? PUENTE.browserS };
  }

  /** La persona de una llave; null si ya no vale (desconectada, desactivada o con otro correo). */
  async function personOf(authorization: string | undefined): Promise<{ user: UserRow; body: BridgeBody } | null> {
    const key = /^Bearer ([0-9a-f-]{36}\.[\w-]{43})$/i.exec(authorization ?? "")?.[1];
    if (!key) return null;
    const userId = key.split(".")[0];
    const row = await store.bridge(userId);
    if (!row || !safeEqual(sha256(key), row.keyHash)) return null;
    const user = await store.userById(userId);
    if (!user || user.disabledAt || (user.email && user.email.toLowerCase() !== row.body.cuenta)) {
      await store.deleteBridge(userId);
      return null;
    }
    return { user, body: row.body };
  }

  async function disconnect(user: UserRow): Promise<void> {
    await store.deleteBridge(user.id);
    for (const m of [asked, wanted, attentive, watching, seenFiles]) m.delete(user.id);
    deps.onChange?.(user);
  }

  async function status(user: UserRow): Promise<BridgeStatus> {
    const [url, row] = await Promise.all([store.platformSetting(BRIDGE_URL), store.bridge(user.id)]);
    return { configurado: Boolean(url), enlazado: Boolean(row), conectado: Boolean(row) && !isStale(row!.seenAt), modo: row ? modeOf(row.body) : googleCouldReach(deps.origin) ? "directo" : "navegador", cuenta: row?.body.cuenta ?? null, visto: row?.seenAt ?? null };
  }

  // ---------------------------------------------------------------------------------------------------- vuelta
  /** Guarda lo que trajo una tarea. Devuelve el servicio que falló por permiso o, con `ok`, el que respondió bien. */
  async function receive(user: UserRow, e: { id: string; datos?: unknown; error?: { clase: string; texto: string } }): Promise<{ service: string; ok: boolean } | null> {
    const [kind, a, b] = e.id.split("|");
    if (kind === "cal") {
      const r = PuenteSchemas.calendario.safeParse(e.datos);
      if (e.error || !r.success) return e.error?.clase === "permiso" ? { service: "Calendar", ok: false } : null;
      const events = r.data.eventos.filter((x) => x.respuesta !== "DECLINED") as BridgeEvent[];
      for (const d of range(a, b)) {
        const from = start(d), to = start(addDays(d, 1));
        await store.putGoogleDay(user.id, "calendario", d, events.filter((x) => (x.todo ? String(x.inicio) <= d && d < String(x.fin) : Number(x.inicio) < to && Number(x.fin) > from)));
        wanted.get(user.id)?.delete(`cal|${d}`);
      }
      return { service: "Calendar", ok: true };
    }
    if (kind === "mail") {
      const r = PuenteSchemas.correo.safeParse(e.datos);
      if (e.error || !r.success) return e.error?.clase === "permiso" ? { service: "Gmail", ok: false } : null;
      const from = start(a), to = start(addDays(a, 1));
      const had = Number(b) > from ? ((await store.googleDays(user.id, "correo", [a]))[0]?.items ?? []) : [];
      const fresh = (r.data.correos as BridgeMail[]).filter((m) => m.hora >= from && m.hora < to);
      const seen = new Set(fresh.map((m) => `${m.caja}:${m.id}`));
      await store.putGoogleDay(user.id, "correo", a, [...had.filter((m) => !seen.has(`${m.caja}:${m.id}`)), ...fresh]);
      wanted.get(user.id)?.delete(`mail|${a}`);
      return { service: "Gmail", ok: true };
    }
    if (kind === "drv") {
      const r = DriveSchemas.versiones.safeParse(e.datos);
      if (e.error || !r.success) return e.error?.clase === "permiso" ? { service: "Google Drive", ok: false } : null;
      seenFiles.set(user.id, {
        at: now(),
        archivos: new Map(r.data.archivos.map((x) => [x.id, x])),
        carpetas: new Map(r.data.carpetas.map((x) => [x.id, "hijos" in x ? x.hijos : x])),
      });
      return { service: "Google Drive", ok: true };
    }
    const service = (await settle(user, e)) ?? "Hojas de cálculo";
    return e.error?.clase === "permiso" ? { service, ok: false } : e.error ? null : { service, ok: true };
  }

  /** Resultado de una tarea de hojas, de Drive o del correo. Una entrega repetida no cambia nada: solo cuenta la primera. Devuelve su servicio. */
  async function settle(user: UserRow, e: { id: string; datos?: unknown; error?: { clase: string; texto: string } }): Promise<string | null> {
    const t = await store.googleTask(user.id, e.id);
    if (!t || t.status !== "entregada") return null;
    if (t.kind !== "hoja_aplicar") {
      const op = t.body.op as ExcelOp | undefined;
      const r = (op ? EXCEL_OPS[op] : t.kind === "hoja_info" ? PuenteSchemas.hojaInfo : PuenteSchemas.hojaLeer).safeParse(e.datos);
      let value = r.success && !e.error ? (r.data as Record<string, unknown>) : { error: e.error ?? { clase: "google", texto: "Google respondió algo que Linky no reconoce." } };
      outbox.delete(t.id);
      if (typeof value.contenido === "string") {
        const { contenido, ...rest } = value;
        inbox.set(t.id, contenido as string);
        value = rest;
      }
      if (!(await store.moveGoogleTask(user.id, t.id, "entregada", r.success && !e.error ? "hecha" : "fallida", value))) inbox.delete(t.id);
      return serviceOf(op);
    }
    if (e.error) {
      // Antes de escribir: no quedó nada. Cualquier otro error pudo ser después: se revisa sin escribir (CHECK_MS).
      if (BEFORE_WRITING.has(e.error.clase) && !checks(t)) await store.moveGoogleTask(user.id, t.id, "entregada", "rechazada", { motivo: e.error.texto });
      return null;
    }
    const r = PuenteSchemas.hojaCambio.safeParse(e.datos);
    if (!r.success) return null;
    const to = { hecha: "hecha", cambio: "cambio", rechazada: "rechazada", sin_aplicar: "rechazada", incierta: "incierta", distinta: "incierta" }[r.data.estado] as "hecha" | "cambio" | "rechazada" | "incierta";
    await store.moveGoogleTask(user.id, t.id, "entregada", to, { motivo: r.data.motivo ?? (r.data.estado === "sin_aplicar" ? "Google no alcanzó a escribir el cambio." : undefined), celdas: r.data.celdas });
    await store.audit(user.id, "sheets.applied", to);
    return null;
  }

  /** Cuántas veces se ha revisado, sin escribir, un cambio entregado cuya respuesta no llegó. */
  const checks = (t: GoogleTaskRow) => Number((t.result as { revisiones?: number } | null)?.revisiones ?? 0);

  /** Lo aprobado y las lecturas de hojas que esperan, y los cambios entregados cuya respuesta no llegó. */
  async function sheetTasks(user: UserRow): Promise<Task[]> {
    const out: Task[] = [];
    const open = (await store.googleTasks(user.id, { status: ["pendiente", "entregada"], limit: 20 })).reverse();
    let heavy = false;
    for (const t of open) {
      // Un cambio en un Excel de Drive lo lleva el servidor paso a paso (excel.ts): nunca va entero al script.
      if (t.kind === "hoja_aplicar" && t.body.excel) {
        if (t.status === "entregada" && now() - (t.sentAt ?? 0) > EXCEL_STUCK_MS) await store.moveGoogleTask(user.id, t.id, "entregada", "incierta", { motivo: "Linky se detuvo mientras subía el archivo: mira en Drive si quedó." });
        continue;
      }
      if (t.status === "pendiente") {
        const extra = outbox.get(t.id);
        if (now() - (t.sentAt ?? t.createdAt) > EXPIRE_MS) await store.moveGoogleTask(user.id, t.id, "pendiente", "vencida", { motivo: "Google no recogió el cambio a tiempo. No se escribió nada." });
        // Un archivo completo por vuelta: así cabe en lo que reciben Google y Linky.
        else if (out.length < 5 && !(heavy && extra) && (await store.moveGoogleTask(user.id, t.id, "pendiente", "entregada"))) {
          heavy ||= Boolean(extra);
          out.push({ ...t.body, ...extra, id: t.id, tipo: typeof t.body.op === "string" ? t.body.op : t.kind });
        }
      } else if (now() - (t.sentAt ?? 0) > CHECK_MS) {
        if (t.kind !== "hoja_aplicar") {
          outbox.delete(t.id);
          await store.moveGoogleTask(user.id, t.id, "entregada", "fallida", { error: { clase: "sin_respuesta", texto: "Google no respondió." } });
        }
        else if (checks(t) >= MAX_CHECKS) await store.moveGoogleTask(user.id, t.id, "entregada", "incierta", { motivo: "Google no confirmó si el cambio quedó." });
        else if (await store.moveGoogleTask(user.id, t.id, "entregada", "entregada", { revisiones: checks(t) + 1 })) out.push({ ...t.body, id: t.id, tipo: "hoja_revisar" });
      }
    }
    return out;
  }

  /** Qué días de Calendar y Gmail hay que volver a leer. */
  async function dataTasks(user: UserRow, mode: BridgeMode): Promise<Task[]> {
    const out: Task[] = [];
    const mine = of(asked, user.id, () => new Map());
    const d0 = today(), yesterday = addDays(d0, -1);
    // Por el navegador la persona está usando Linky: no hay horas de descanso.
    const fresh = mode === "directo" && quiet() ? QUIET_FRESH_MS : FRESH_MS;
    const ask = (key: string, t: Task, again = RETRY_MS) => {
      if (now() - (mine.get(key) ?? 0) < again) return;
      mine.set(key, now());
      out.push(t);
    };
    const want = [...(wanted.get(user.id) ?? [])];
    const cal = await store.googleDaysRead(user.id, "calendario");
    const calendar = (a: string, b: string): Task => ({ id: `cal|${a}|${b}`, tipo: "calendario", desde: start(a), hasta: start(addDays(b, 1)) });
    const edge = cal.get(addDays(d0, AHEAD - 1)) ?? cal.get(addDays(d0, AHEAD));
    if (!cal.has(d0) || edge === undefined || now() - edge > FULL_MS) ask("cal", calendar(addDays(d0, -BACK), addDays(d0, AHEAD)));
    else if (now() - cal.get(d0)! > fresh) ask("cal-hoy", calendar(d0, addDays(d0, 1)));
    for (const w of want.filter((x) => x.startsWith("cal|"))) ask(w, calendar(w.slice(4), w.slice(4)), 30_000);

    const mail = await store.googleDaysRead(user.id, "correo");
    const letters = async (d: string): Promise<Task> => {
      // Solo lo posterior al último correo que ya se tiene.
      const last = Math.max(0, ...((await store.googleDays(user.id, "correo", [d]))[0]?.items.map((m) => m.hora) ?? []));
      const from = Math.max(start(d), last + 1);
      return { id: `mail|${d}|${from}`, tipo: "correo", desde: from, hasta: start(addDays(d, 1)) };
    };
    if (now() - (mail.get(d0) ?? 0) > fresh) ask("mail-hoy", await letters(d0));
    if ((mail.get(yesterday) ?? 0) < start(d0)) ask("mail-ayer", await letters(yesterday));
    for (const w of want.filter((x) => x.startsWith("mail|"))) ask(w, await letters(w.slice(5)), 30_000);
    // Lo que vigilan sus automatizaciones «cuando cambie una hoja o un archivo» (puente 5 en adelante).
    const w = watching.get(user.id);
    const every = deps.filesMs ?? (mode === "directo" && quiet() ? QUIET_FILES_MS : FILES_MS);
    if (w && (w.archivos.length || w.carpetas.length) && now() - w.asked >= every) {
      w.asked = now();
      out.push({ id: `drv|${w.asked}`, tipo: "drive_versiones", archivos: w.archivos, carpetas: w.carpetas });
    }
    return out;
  }

  /** Lo que vigilan las automatizaciones de la persona (ids de Drive). Algo nuevo se lee en la próxima vuelta. */
  function watchFiles(userId: string, archivos: string[], carpetas: string[]) {
    const a = [...new Set(archivos)].slice(0, 20), c = [...new Set(carpetas)].slice(0, 5);
    const was = watching.get(userId);
    if (!a.length && !c.length) return void watching.delete(userId);
    const fresh = !was || a.some((x) => !was.archivos.includes(x)) || c.some((x) => !was.carpetas.includes(x));
    watching.set(userId, { archivos: a, carpetas: c, asked: fresh ? 0 : was.asked });
  }
  const filesSeen = (userId: string): FilesSeen | null => seenFiles.get(userId) ?? null;

  /** Una vuelta del puente: recibe lo anterior y responde qué sigue. null: demasiadas en un minuto. */
  async function lap(who: { user: UserRow; body: BridgeBody }, body: unknown): Promise<Reply | null> {
    const { user } = who;
    const minute = Math.floor(now() / 60_000);
    const l = of(laps, user.id, () => ({ minute, n: 0 }));
    if (l.minute !== minute) Object.assign(l, { minute, n: 0 });
    if (++l.n > (deps.lapsPerMinute ?? LAPS_PER_MINUTE)) return null;
    const p = PuenteSchemas.vuelta.safeParse(body);
    if (!p.success) throw expected(MSG.invalid, 400);
    const problems = new Set(who.body.problemas);
    for (const e of p.data.entregas) {
      const r = await receive(user, e);
      if (r) problems[r.ok ? "delete" : "add"](r.service);
    }
    const problemas = [...problems];
    await store.touchBridge(user.id, { ...who.body, version: p.data.version, problemas });
    if (problemas.join() !== who.body.problemas.join()) deps.onChange?.(user);
    if (p.data.entregas.length) wake(user.id);
    const tareas = [...(await sheetTasks(user)), ...(await dataTasks(user, modeOf(who.body)))];
    if (tareas.length) return { tareas };
    const a = attentive.get(user.id);
    if (a && a.until > now()) {
      if (a.day !== today()) Object.assign(a, { day: today(), laps: 0 });
      if (++a.laps <= ATTENTIVE_LAPS) return { tareas, espera: ATTENTIVE_S };
    }
    return quiet() ? { tareas, pausa: QUIET_PAUSE_S } : { tareas };
  }

  // ------------------------------------------------------------------------------------------------- lo que usa Linky
  /** Pone una tarea para el script. `extra`: lo pesado, que va solo en memoria hasta que el script la recoge. */
  async function send(user: UserRow, kind: Exclude<GoogleTaskKind, "hoja_aplicar">, body: Record<string, unknown>, extra?: Record<string, unknown>): Promise<string> {
    const row = await store.bridge(user.id);
    if (!row) throw expected("Conecta tu Google en Conectores › Google para leer hojas de cálculo.", 409);
    if (!answers(row)) throw expected(modeOf(row.body) === "navegador" ? MSG.bridgePaused : "Tu Google dejó de enviarle datos a Linky: vuelve a conectarlo en Conectores › Google.", 409);
    beAttentive(user.id);
    if (!extra) return store.addGoogleTask(user.id, kind, "pendiente", body);
    // Primero en memoria y luego en la cola: ninguna vuelta la recoge sin lo que lleva.
    const id = await store.addGoogleTask(user.id, kind, "propuesta", body);
    outbox.set(id, extra);
    await store.moveGoogleTask(user.id, id, "propuesta", "pendiente");
    return id;
  }
  /** Lo que trajo una tarea, con lo pesado (que se entrega una sola vez). null: aún no termina. */
  const outcome = (t: GoogleTaskRow): GoogleTaskRow => {
    const contenido = inbox.get(t.id);
    inbox.delete(t.id);
    return contenido === undefined ? t : { ...t, result: { ...t.result, contenido } };
  };
  /** Pide algo de una hoja y espera el resultado. */
  async function ask(user: UserRow, kind: Exclude<GoogleTaskKind, "hoja_aplicar">, body: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const id = await send(user, kind, body);
    const t = await finished(user, id, signal);
    if (!t) throw expected(`Google no respondió a tiempo. Intenta de nuevo en ${modeOf((await store.bridge(user.id))?.body) === "directo" && quiet() ? "unos minutos" : "un minuto"}.`, 409);
    const done = outcome(t);
    const error = (done.result as { error?: { texto?: string } } | null)?.error;
    if (done.status !== "hecha" || error) throw expected(error?.texto ?? "Google no respondió.", 409);
    return done.result!;
  }
  const finished = (user: UserRow, id: string, signal?: AbortSignal, ms?: number) =>
    until<GoogleTaskRow>(user.id, async () => {
      const t = await store.googleTask(user.id, id);
      return !t || ["pendiente", "entregada"].includes(t.status) ? null : t;
    }, ms, signal);

  /** ¿Se puede mandar ya algo a Google en nombre de esta persona? Si no, qué tiene que hacer. */
  async function ready(user: UserRow): Promise<string | null> {
    const row = await store.bridge(user.id);
    if (row && answers(row)) return null;
    return row && modeOf(row.body) === "navegador" ? MSG.bridgePaused : "Tu Google no está conectado: conéctalo en Conectores › Google.";
  }

  /** El enlace de Google Chat de la persona: el suyo o, sin uno, el que su líder puso para el equipo. */
  async function chatSpaceOf(user: UserRow) {
    const own = await store.chatSpace(user.id);
    if (own || !user.leaderId || !user.leaderConfirmed) return own ? { ...own, own: true } : null;
    const leader = await store.userById(user.leaderId);
    const shared = leader && !leader.disabledAt ? await store.chatSpace(leader.id) : null;
    return shared?.team ? { ...shared, own: false } : null;
  }

  /** Lo que un comando del CLI necesita de Google: un archivo cifrado con una llave de esa llamada, que se borra al terminar. */
  async function forCli(ws: Workspace, args: string[], limitMs?: number): Promise<{ env: Record<string, string>; done: () => Promise<void> } | null> {
    const [cmd, sub] = args;
    const chat = cmd === "chat" || cmd === "doctor";
    const reads = READERS.has(cmd) && (cmd !== "azure" || sub === "hours" || sub === "expires");
    if (!chat && !reads) return null;
    const user = await store.userById(ws.userId);
    if (!user) return null;
    const env: Record<string, string> = {};
    if (chat) {
      const space = await chatSpaceOf(user);
      if (space) {
        recordSecretAccess("google.chat-webhook", "read", "ok", "derived", user.id);
        Object.assign(env, { [CHAT_WEBHOOK_ENV]: space.url, [CHAT_SPACE_ENV]: space.name, [CHAT_AUTHOR_ENV]: user.name });
      }
    }
    const row = reads ? await store.bridge(user.id) : null;
    if (!row) return Object.keys(env).length ? { env, done: async () => undefined } : null;

    const value = (flag: string) => args.find((a) => a.startsWith(`${flag}=`))?.slice(flag.length + 1) ?? (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
    const asOf = value("--date");
    const date = /^\d{4}-\d{2}-\d{2}$/.test(asOf ?? "") ? asOf! : today();
    const weeks = Math.min(8, Number(value("--weeks") ?? 0) || 0);
    const days = range(addDays(date, -7 * weeks), date);
    const needs = [...(cmd !== "mail" ? [`cal|${date}`] : []), ...(cmd === "mail" || args.includes("--mail") ? [`mail|${date}`] : [])];
    const stale = isStale(row.seenAt);
    // Un día que Google aún no ha traído se pide y se espera la siguiente vuelta. Los diagnósticos y las cuentas no esperan.
    if (answers(row) && cmd !== "doctor" && cmd !== "alerts" && cmd !== "google") {
      const missing = async () => {
        const [c, m] = await Promise.all([store.googleDaysRead(user.id, "calendario"), store.googleDaysRead(user.id, "correo")]);
        return needs.filter((n) => !(n.startsWith("cal|") ? c.has(n.slice(4)) : m.has(n.slice(5))) && !row.body.problemas.includes(n.startsWith("cal|") ? "Calendar" : "Gmail"));
      };
      const first = await missing();
      if (first.length) {
        const set = of(wanted, user.id, () => new Set());
        first.forEach((n) => set.add(n));
        beAttentive(user.id);
        // Nunca más que el tiempo que le da quien llama: sin respuesta, el comando sigue con lo que ya hay.
        await until(user.id, async () => ((await missing()).length ? null : true), undefined, undefined, limitMs);
      }
    }
    const [calendario, correo] = await Promise.all([store.googleDays(user.id, "calendario", days), store.googleDays(user.id, "correo", [date])]);
    const key = randomBytes(32);
    const file = path.join(ws.scratchDir, `${randomToken(12)}.google`);
    await mkdir(ws.scratchDir, { recursive: true, mode: 0o700 });
    const { cuenta, problemas, modo } = (await store.bridge(user.id))?.body ?? row.body;
    await writeFile(file, sealBridge(key, { cuenta, visto: row.seenAt, atrasado: stale, navegador: modo === "navegador", problemas, calendario: Object.fromEntries(calendario.map((d) => [d.day, d.items])), correo: Object.fromEntries(correo.map((d) => [d.day, d.items])) }), { mode: 0o600 });
    return { env: { ...env, [BRIDGE_FILE_ENV]: file, [BRIDGE_KEY_ENV]: key.toString("base64") }, done: () => rm(file, { force: true }) };
  }

  /** Espera una tarea puesta con `send`; con lo pesado que trajo. null: no terminó en `ms`. */
  const wait = async (user: UserRow, id: string, ms?: number, signal?: AbortSignal) => {
    const t = await finished(user, id, signal, ms);
    return t && outcome(t);
  };

  /** La versión del puente que tiene conectado la persona (0: ninguno). */
  const version = async (userId: string) => (await store.bridge(userId))?.body.version ?? 0;

  return { begin, exchange, join, browserLap, ready, personOf, disconnect, status, lap, ask, send, wait, finished, beAttentive, chatSpaceOf, forCli, until, watchFiles, filesSeen, version };
}
