/**
 * Plataforma: respaldos programados dentro del servidor, monitoreo (base, disco, respaldos, prueba de restauración,
 * errores recientes) y alertas para el admin. Las alertas se ven en el panel de administración y, si hay webhook
 * configurado, se avisan también a un espacio de Google Chat (chat-alerts.ts).
 * El estado de los respaldos vive en estado.json dentro de la carpeta de respaldos (lo comparten el servidor y el comando).
 */
import { statSync } from "node:fs";
import { readdir, statfs } from "node:fs/promises";
import path from "node:path";
import type { PlatformAlert, PlatformDisk, PlatformHealth } from "../../shared/protocol.js";
import type { Config } from "../config.js";
import type { Store } from "../store/db.js";
import { createChatAlerts, type ChatAlerts } from "./chat-alerts.js";
import { backupItems, readEstado, runCycle, runTest, type Estado, type Target } from "./backup.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Tras un respaldo fallido se reintenta como mucho a la hora, aunque la frecuencia sea menor. */
const RETRY_MS = HOUR;
/** Errores de la plataforma en esta ventana que cuentan como "repetidos". */
const ERRORS_WINDOW_MS = 15 * MINUTE;
const ERRORS_REPEATED = 5;
const CRITICAL_DISK_PCT = 95;
const ERRORS_KEEP = 50;

export type ErrorEvent = { at: number; tipo: string; detalle: string };

export type AlertInput = {
  now: number;
  baseOk: boolean;
  activo: boolean;
  everyMs: number;
  startedAt: number;
  estado: Estado;
  disks: PlatformDisk[];
  recentErrors: number;
  sameDisk: boolean;
};

const pct = (n: number) => `${n.toLocaleString("es-CO", { maximumFractionDigits: 0 })} %`;

/** Reglas de alerta (puras, probadas aparte). */
export function buildAlerts(i: AlertInput): PlatformAlert[] {
  const out: PlatformAlert[] = [];
  const add = (id: string, nivel: PlatformAlert["nivel"], titulo: string, detalle: string) => void out.push({ id, nivel, titulo, detalle });
  if (!i.baseOk) add("base", "critico", "La base de datos no responde", "Revisa el servicio de la base y el registro del servidor.");
  const last = i.estado.ultimoRespaldo;
  if (last && !last.ok) add("respaldo-fallo", "critico", "El último respaldo falló", last.error ?? "Sin detalle.");
  const test = i.estado.ultimaPrueba;
  if (test && !test.ok) add("prueba-fallo", "critico", "La prueba de restauración falló", test.error ?? "Sin detalle.");
  if (!i.activo) add("respaldo-apagado", "atencion", "Los respaldos automáticos están apagados", "Actívalos con LINKY_WEB_RESPALDO_CADA_H (horas entre respaldos).");
  else if (last?.ok && i.now - last.at > 2 * i.everyMs + HOUR) add("respaldo-atrasado", "atencion", "Hay un respaldo atrasado", "Pasó más del doble del tiempo configurado desde el último respaldo correcto.");
  else if (!last && i.now - i.startedAt > 10 * MINUTE) add("respaldo-ninguno", "atencion", "Todavía no hay respaldos", "El servidor lleva un rato en marcha y no ha completado ninguno.");
  for (const d of i.disks) {
    const donde = d.nombre === "datos" ? "de los datos" : "de los respaldos";
    if (d.usadoPct >= CRITICAL_DISK_PCT) add(`disco-${d.nombre}`, "critico", `El disco ${donde} casi está lleno`, `Usado ${pct(d.usadoPct)}. Libera espacio o amplíalo antes de que falle una escritura.`);
    else if (d.usadoPct >= d.umbralPct) add(`disco-${d.nombre}`, "atencion", `El disco ${donde} pasó el umbral`, `Usado ${pct(d.usadoPct)} (umbral ${pct(d.umbralPct)}).`);
  }
  if (i.recentErrors >= ERRORS_REPEATED) add("errores", "atencion", "Errores repetidos", `${i.recentErrors} errores del servidor en los últimos ${ERRORS_WINDOW_MS / MINUTE} minutos. Revisa el registro del servidor.`);
  if (i.sameDisk) add("respaldo-mismo-disco", "info", "Los respaldos están en el mismo disco que los datos", "Si ese disco falla se pierden los dos. Apunta LINKY_WEB_RESPALDO_DIR a un volumen o disco distinto.");
  return out;
}

export function overallState(alerts: PlatformAlert[]): PlatformHealth["estado"] {
  return alerts.some((a) => a.nivel === "critico") ? "critico" : alerts.some((a) => a.nivel === "atencion") ? "atencion" : "ok";
}

type StatFs = (dir: string) => Promise<{ blocks: number; bsize: number; bavail: number }>;

async function diskOf(nombre: PlatformDisk["nombre"], dir: string, threshold: number, fsStat: StatFs = statfs): Promise<PlatformDisk | null> {
  // La carpeta de respaldos puede no existir todavía: se mide el primer directorio existente hacia arriba.
  let at = dir;
  for (let n = 0; n < 8; n++) {
    try {
      const s = await fsStat(at);
      const total = s.blocks * s.bsize;
      const free = s.bavail * s.bsize;
      return total > 0 ? { nombre, usadoPct: Math.round((1 - free / total) * 1000) / 10, libreBytes: free, totalBytes: total, umbralPct: threshold } : null;
    } catch {
      const up = path.dirname(at);
      if (up === at) return null;
      at = up;
    }
  }
  return null;
}

const devOf = (p: string): number | null => {
  let at = p;
  for (let n = 0; n < 8; n++) {
    try {
      return statSync(at).dev;
    } catch {
      const up = path.dirname(at);
      if (up === at) return null;
      at = up;
    }
  }
  return null;
};

export type Platform = ReturnType<typeof createPlatform>;
type Log = { warn(o: unknown, m?: string): void; error(o: unknown, m?: string): void };

export function createPlatform(
  config: Pick<Config, "dataDir" | "database" | "respaldo"> & Partial<Pick<Config, "alertasChat">>,
  store: Store,
  opts: { now?: () => number; log?: Log; chatFetch?: Parameters<typeof createChatAlerts>[0]["fetch"]; statfs?: StatFs } = {},
) {
  const now = opts.now ?? Date.now;
  const startedAt = now();
  const cfg = config.respaldo;
  const errors: ErrorEvent[] = [];
  let running: "respaldo" | "prueba" | null = null;
  let timer: NodeJS.Timeout | null = null;
  let log: Log | undefined = opts.log;
  const chat: ChatAlerts = createChatAlerts({ webhook: config.alertasChat?.webhook ?? null, dataDir: config.dataDir, now, fetch: opts.chatFetch, log: () => log });
  // Los manifiestos se releen solo si la carpeta de respaldos cambió (alta o baja de un respaldo, también desde el comando).
  let itemsCache: { stamp: string; items: Awaited<ReturnType<typeof backupItems>> } | null = null;

  const target: Target = config.database ? { kind: "postgres", dataDir: config.dataDir, database: config.database } : { kind: "sqlite", dataDir: config.dataDir };
  const backupOpts = { dir: cfg.dir, retain: cfg.retain, now };

  /** Un error o aviso de la plataforma (solo tipo y texto corto: nunca contenido de personas). */
  function record(tipo: string, detalle: string) {
    errors.unshift({ at: now(), tipo, detalle: detalle.slice(0, 200) });
    errors.length = Math.min(errors.length, ERRORS_KEEP);
  }
  const recentErrors = () => errors.filter((e) => e.tipo !== "respaldo" && e.tipo !== "prueba" && now() - e.at <= ERRORS_WINDOW_MS).length;

  async function audit(userId: string | null, action: string, detail: string) {
    await store.audit(userId, action, detail).catch(() => undefined);
  }

  /** Respaldo y prueba, uno a la vez (también frente a otro proceso, por el bloqueo de la carpeta). */
  async function runBackup(userId: string | null, how: "auto" | "manual") {
    if (running) return { ok: false as const, busy: true };
    running = "respaldo";
    try {
      const r = await runCycle(target, backupOpts, (e, what) => log?.error({ err: (e as Error).message, causa: ((e as Error).cause as Error | undefined)?.message }, `falló ${what}`));
      itemsCache = null;
      const mode = how === "auto" ? "automático" : "manual";
      if (r.respaldo.ok) {
        await audit(userId, "platform.backup", `${mode}: ${r.respaldo.nombre}, ${r.respaldo.retirados.length} retirados por retención`);
      } else if (!r.respaldo.error.startsWith("Ya hay un respaldo")) {
        record("respaldo", r.respaldo.error);
        await audit(userId, "platform.backup", `${mode}: falló. ${r.respaldo.error}`);
      }
      if (r.prueba) {
        if (!r.prueba.ok) record("prueba", r.prueba.error);
        await audit(userId, "platform.restore-test", r.prueba.ok ? `${r.prueba.nombre}: ${r.prueba.filas.total} filas coinciden` : `falló. ${r.prueba.error}`);
      }
      return { ok: r.respaldo.ok && (r.prueba?.ok ?? false), busy: false };
    } finally {
      running = null;
    }
  }

  async function runRestoreTest(userId: string | null) {
    if (running) return { ok: false as const, busy: true };
    running = "prueba";
    try {
      const r = await runTest(target, backupOpts, undefined, (e) => log?.error({ err: (e as Error).message, causa: ((e as Error).cause as Error | undefined)?.message }, "falló la prueba de restauración"));
      if (!r.ok) record("prueba", r.error);
      await audit(userId, "platform.restore-test", r.ok ? `${r.nombre}: ${r.filas.total} filas coinciden` : `falló. ${r.error}`);
      return { ok: r.ok, busy: false };
    } finally {
      running = null;
    }
  }

  /** Un respaldo si toca: sin respaldos todavía, o pasada la frecuencia desde el último intento (a la hora si el último falló). */
  async function tick(): Promise<boolean> {
    if (!cfg.everyMs || running) return false;
    const last = (await readEstado(cfg.dir)).ultimoRespaldo;
    const wait = !last ? 0 : last.ok ? cfg.everyMs : Math.min(cfg.everyMs, RETRY_MS);
    if (last && now() - last.at < wait) return false;
    await runBackup(null, "auto");
    return true;
  }

  async function health(): Promise<PlatformHealth> {
    const t0 = performance.now();
    const baseOk = await store.userIds().then(
      () => true,
      () => false,
    );
    const latenciaMs = Math.round(performance.now() - t0);
    const estado = await readEstado(cfg.dir);
    const stamp = ((await readdir(cfg.dir).catch(() => [] as string[])).filter((n) => n.startsWith("respaldo-")).sort()).join("|");
    if (!itemsCache || itemsCache.stamp !== stamp) itemsCache = { stamp, items: await backupItems(cfg.dir) };
    const disks = (await Promise.all([diskOf("datos", config.dataDir, cfg.diskAlertPct, opts.statfs), diskOf("respaldos", cfg.dir, cfg.diskAlertPct, opts.statfs)])).filter((d): d is PlatformDisk => d !== null);
    const a = devOf(config.dataDir);
    const b = devOf(cfg.dir);
    const alertas = buildAlerts({
      now: now(),
      baseOk,
      activo: cfg.everyMs > 0,
      everyMs: cfg.everyMs,
      startedAt,
      estado,
      disks,
      recentErrors: recentErrors(),
      sameDisk: a !== null && a === b && a !== 0,
    });
    const last = estado.ultimoRespaldo;
    const aviso = chat.failureAlert();
    if (aviso) alertas.push(aviso);
    return {
      estado: overallState(alertas),
      generadoEn: now(),
      base: { ok: baseOk, motor: target.kind, latenciaMs },
      disco: disks,
      respaldos: {
        activo: cfg.everyMs > 0,
        cadaH: cfg.everyMs / HOUR,
        retener: cfg.retain,
        enCurso: running !== null,
        ultimo: last ?? null,
        proximo: cfg.everyMs > 0 ? (last ? last.at + (last.ok ? cfg.everyMs : Math.min(cfg.everyMs, RETRY_MS)) : startedAt + 30_000) : null,
        guardados: itemsCache.items,
      },
      prueba: estado.ultimaPrueba ?? null,
      errores: errors.slice(0, 10),
      alertas,
    };
  }

  /** Avisa a Google Chat las alertas nuevas y las resueltas (sin webhook no hace nada). Nunca lanza. */
  async function notify(): Promise<void> {
    if (!chat.enabled) return;
    try {
      await chat.sync((await health()).alertas);
    } catch (e) {
      log?.warn({ err: (e as Error).message }, "no se pudo revisar la plataforma para avisar a Google Chat");
    }
  }

  return {
    record,
    health,
    tick,
    notify,
    runBackup,
    runRestoreTest,
    get running() {
      return running;
    },
    /** Arranca la programación: una pasada poco después de arrancar y luego cada minuto. */
    start(logger: Log) {
      log = logger;
      if (timer) return;
      const run = () => {
        if (cfg.everyMs)
          void tick().catch((e: Error) => {
            record("respaldo", "No se pudo programar el respaldo.");
            logger.error({ err: e.message }, "falló la programación de respaldos");
          });
        void notify();
      };
      if (!cfg.everyMs && !chat.enabled) return;
      setTimeout(run, 30_000).unref();
      timer = setInterval(run, MINUTE);
      timer.unref();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

