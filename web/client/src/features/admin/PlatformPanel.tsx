/**
 * Plataforma (solo admin): salud de la base y el disco, respaldos, prueba de restauración, errores recientes y alertas.
 * Muestra conteos y estados, nunca contenido de nadie. Respaldar y probar son a pedido; restaurar es un comando del servidor.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { PlatformAlert, PlatformHealth } from "../../../../shared/protocol";
import { api } from "../../api";
import { Icon } from "../../ui/icons";
import { Button, Spinner, useToast } from "../../ui/primitives";

const when = (ms: number) => new Date(ms).toLocaleString("es-CO", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const num = (n: number) => n.toLocaleString("es-CO");

function size(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.ceil(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toLocaleString("es-CO", { maximumFractionDigits: 1 })} MB`;
  return `${(bytes / 1024 ** 3).toLocaleString("es-CO", { maximumFractionDigits: 1 })} GB`;
}

function duration(ms: number) {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toLocaleString("es-CO", { maximumFractionDigits: 1 })} s`;
}

const LEVEL: Record<PlatformAlert["nivel"], string> = { critico: "Crítico", atencion: "Atención", info: "Aviso" };
const STATE: Record<PlatformHealth["estado"], string> = { ok: "Todo en orden", atencion: "Requiere atención", critico: "Requiere acción ahora" };

export function PlatformPanel({ active }: { active: boolean }) {
  const [health, setHealth] = useState<PlatformHealth | null>(null);
  const [pending, setPending] = useState<"run" | "test" | null>(null);
  const toast = useToast();
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const h = await api.platform();
      if (alive.current) setHealth(h);
      return h;
    } catch (e) {
      toast("error", (e as Error).message);
      return null;
    }
  }, [toast]);

  useEffect(() => {
    alive.current = true;
    if (active) void load();
    return () => {
      alive.current = false;
    };
  }, [active, load]);

  // Mientras corre un respaldo o una prueba, se consulta el estado hasta que termine.
  useEffect(() => {
    if (!active || !health?.respaldos.enCurso) return;
    const t = setInterval(() => void load().then((h) => h && !h.respaldos.enCurso && setPending(null)), 1500);
    return () => clearInterval(t);
  }, [active, health?.respaldos.enCurso, load]);

  const start = async (kind: "run" | "test") => {
    setPending(kind);
    try {
      await (kind === "run" ? api.runBackup() : api.testBackup());
      const h = await load();
      if (h && !h.respaldos.enCurso) setPending(null);
      else if (h) toast("ok", kind === "run" ? "Respaldo en curso." : "Prueba en curso.");
    } catch (e) {
      setPending(null);
      toast("error", (e as Error).message);
    }
  };

  if (!health) {
    return (
      <div className="center pad">
        <Spinner size={20} />
      </div>
    );
  }

  const busy = health.respaldos.enCurso || pending !== null;
  const last = health.respaldos.ultimo;
  const test = health.prueba;

  return (
    <div className="platform">
      <div className={`platform__state platform__state--${health.estado}`} role="status">
        <Icon name={health.estado === "ok" ? "check" : "alert"} size={18} />
        <strong>{STATE[health.estado]}</strong>
        <span className="muted small">Actualizado {when(health.generadoEn)}</span>
        <Button size="sm" icon="refresh" onClick={() => void load()}>
          Actualizar
        </Button>
      </div>

      {health.alertas.length > 0 && (
        <ul className="platform__alerts" aria-label="Alertas">
          {health.alertas.map((a) => (
            <li key={a.id} className={`platform__alert platform__alert--${a.nivel}`}>
              <span className="tag">{LEVEL[a.nivel]}</span>
              <div>
                <strong>{a.titulo}</strong>
                <p>{a.detalle}</p>
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="platform__grid">
        <section className="platform__card" aria-label="Base de datos">
          <h3>Base de datos</h3>
          <p className={health.base.ok ? "platform__ok" : "platform__bad"}>{health.base.ok ? "Responde" : "No responde"}</p>
          <p className="muted small">
            {health.base.motor === "postgres" ? "PostgreSQL" : "SQLite"} · {health.base.latenciaMs} ms
          </p>
        </section>
        {health.disco.map((d) => (
          <section key={d.nombre} className="platform__card" aria-label={`Disco de ${d.nombre}`}>
            <h3>Disco de {d.nombre}</h3>
            <p className={d.usadoPct >= 95 ? "platform__bad" : d.usadoPct >= d.umbralPct ? "platform__warn" : "platform__ok"}>{d.usadoPct.toLocaleString("es-CO", { maximumFractionDigits: 1 })} % usado</p>
            <div className="platform__bar" aria-hidden="true">
              <span style={{ width: `${Math.min(100, d.usadoPct)}%` }} className={d.usadoPct >= 95 ? "is-bad" : d.usadoPct >= d.umbralPct ? "is-warn" : ""} />
            </div>
            <p className="muted small">
              Libre {size(d.libreBytes)} de {size(d.totalBytes)} · alerta desde {d.umbralPct} %
            </p>
          </section>
        ))}
        <section className="platform__card" aria-label="Último respaldo">
          <h3>Último respaldo</h3>
          {last ? (
            <>
              <p className={last.ok ? "platform__ok" : "platform__bad"}>{last.ok ? "Correcto" : "Falló"}</p>
              <p className="muted small">
                {when(last.at)} · {duration(last.duracionMs)}
                {last.bytes !== null ? ` · ${size(last.bytes)}` : ""}
              </p>
              {last.error && <p className="platform__bad small">{last.error}</p>}
            </>
          ) : (
            <p className="muted">Todavía no hay</p>
          )}
          <p className="muted small">
            {health.respaldos.activo
              ? `Cada ${health.respaldos.cadaH.toLocaleString("es-CO", { maximumFractionDigits: 1 })} h · se conservan ${health.respaldos.retener}${health.respaldos.proximo ? ` · próximo ${when(health.respaldos.proximo)}` : ""}`
              : "Respaldos automáticos apagados"}
          </p>
        </section>
        <section className="platform__card" aria-label="Prueba de restauración">
          <h3>Prueba de restauración</h3>
          {test ? (
            <>
              <p className={test.ok ? "platform__ok" : "platform__bad"}>{test.ok ? "Correcta" : "Falló"}</p>
              <p className="muted small">
                {when(test.at)} · {duration(test.duracionMs)}
              </p>
              {test.filas && (
                <p className="muted small">
                  {num(test.filas.usuarios)} usuarios · {num(test.filas.conversaciones)} conversaciones · {num(test.filas.memorias)} memorias · {num(test.filas.adjuntos)} adjuntos registrados
                </p>
              )}
              {test.error && <p className="platform__bad small">{test.error}</p>}
            </>
          ) : (
            <p className="muted">Todavía no hay</p>
          )}
          <p className="muted small">Se hace sola tras cada respaldo: restaura en un lugar temporal, abre la base y cuenta las filas.</p>
        </section>
      </div>

      <div className="platform__actions">
        <Button variant="primary" icon="download" loading={busy && pending !== "test"} disabled={busy} onClick={() => void start("run")}>
          Respaldar ahora
        </Button>
        <Button icon="shield" loading={busy && pending === "test"} disabled={busy} onClick={() => void start("test")}>
          Probar el último respaldo
        </Button>
      </div>

      <h3 className="platform__title">Respaldos guardados</h3>
      {health.respaldos.guardados.length ? (
        <ul className="audit-list platform__backups" aria-label="Respaldos guardados">
          {health.respaldos.guardados.map((b) => (
            <li key={b.nombre}>
              <span className="audit-list__action">{when(b.at)}</span>
              <span className="audit-list__who">{size(b.bytes)}</span>
              <span className="audit-list__detail">
                <code>{b.nombre}</code> · {num(b.filas.total)} filas · {num(b.archivosAdjuntos)} adjuntos · {b.motor === "postgres" ? "PostgreSQL" : "SQLite"}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">Aún no hay respaldos guardados.</p>
      )}
      <p className="muted small">Restaurar se hace desde la terminal del servidor (comando web:respaldos, opción restaurar), nunca desde la web. La clave maestra no va en el respaldo: guárdala aparte.</p>

      <h3 className="platform__title">Errores recientes</h3>
      {health.errores.length ? (
        <ul className="audit-list" aria-label="Errores recientes">
          {health.errores.map((e, i) => (
            <li key={i}>
              <span className="audit-list__at">{when(e.at)}</span>
              <span className="audit-list__action">{e.tipo}</span>
              <span className="audit-list__who">{e.detalle}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">Sin errores registrados desde que arrancó el servidor.</p>
      )}
    </div>
  );
}
