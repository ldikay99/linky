/**
 * «Puedo crear HU»: quien en Azure sí puede crear HU en un proyecto lo activa aquí y desde ahí crea, clona y refina sus HU
 * sin pasar por el líder (siempre con vista previa y su aprobación). Linky lo comprueba en Azure con su token sin crear
 * nada; si Azure no lo permite, dice por qué y ofrece pedírsela al líder. Su líder (a su equipo) o un admin también se lo
 * activan o se lo quitan. Lo mismo se pide en el chat («yo puedo crear mis HU»).
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { AzurePlace, AzureProjects, HuGrantView, HuPermissionChange, HuPermissionView } from "../../../../shared/protocol";
import { api } from "../../api";
import { Icon } from "../../ui/icons";
import { Button, Spinner, useToast } from "../../ui/primitives";
import { Dropdown } from "../../ui/select";
import { placeKey, placeOf } from "./lib";

// ---- lo que se sabe del permiso, compartido por el panel de Azure, sus ajustes y el editor de automatizaciones
let known: HuPermissionView | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
function load(force = false): Promise<void> {
  if (loading && !force) return loading;
  loading = api
    .huPermission()
    .then((v) => {
      known = v;
      emit();
    })
    .catch(() => undefined)
    .finally(() => (loading = null));
  return loading;
}
const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
const orgId = (o: string) => o.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "").replace(/^dev\.azure\.com\//, "");
const samePlace = (g: { org: string; proyecto: string }, p: AzurePlace) => norm(g.proyecto) === norm(p.proyecto) && (!g.org || !p.org || orgId(g.org) === orgId(p.org));

/** El permiso de la persona: si su rol ya crea HU, dónde lo activó, y `createsIn` para un proyecto (sin proyecto: en alguno). */
export function useHuPermission() {
  const view = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => known,
  );
  useEffect(() => {
    if (!known) void load();
  }, []);
  const createsIn = useCallback(
    (place?: AzurePlace | null) => {
      if (!view) return false;
      if (view.porRol) return true;
      const active = view.proyectos.filter((g) => g.estado === "activo");
      return place ? active.some((g) => samePlace(g, place)) : active.length > 0;
    },
    [view],
  );
  return { view, createsIn, reload: () => load(true) };
}

/** Lo que respondió Azure, dicho corto, y qué sigue. */
function Outcome({ r, onAskLeader }: { r: HuPermissionChange; onAskLeader?: () => void }) {
  const ok = r.estado !== "no";
  return (
    <div className={`notice notice--${ok ? "ok" : "warn"} hu-outcome`} role={ok ? "status" : "alert"}>
      <Icon name={ok ? "check" : "alert"} size={16} />
      <span>
        {r.mensaje}
        {!ok && onAskLeader && (
          <>
            {" "}
            <button type="button" className="link-btn" onClick={onAskLeader}>
              Pedírsela a mi líder
            </button>
          </>
        )}
      </span>
    </div>
  );
}

/** Proyectos de sus organizaciones para elegir dónde (se leen una vez). */
function useProjects(enabled: boolean) {
  const [data, setData] = useState<AzureProjects | null>(null);
  useEffect(() => {
    if (!enabled || data) return;
    let live = true;
    api
      .azureProjects()
      .then((d) => live && setData(d))
      .catch(() => live && setData({ proyectos: [], pendientes: [], errores: [] }));
    return () => {
      live = false;
    };
  }, [enabled, data]);
  return data;
}

/**
 * «Yo puedo crear HU en este proyecto». Con `place`, ese proyecto; sin él, la persona lo elige. Lo comprueba en Azure
 * (sin crear nada) y dice cómo quedó.
 */
export function HuActivate({ place, compact, onDone, onAskLeader, who }: { place?: AzurePlace | null; compact?: boolean; onDone?: (r: HuPermissionChange) => void; onAskLeader?: () => void; /** Activárselo a otra persona (líder o admin). */ who?: { id: string; nombre: string } }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<HuPermissionChange | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [picked, setPicked] = useState("");
  const projects = useProjects(choosing);
  const run = async (p: AzurePlace | undefined) => {
    setBusy(true);
    setResult(null);
    try {
      const b = p ? { org: p.org || undefined, proyecto: p.proyecto } : {};
      const r = who ? await api.setTeamHuPermission(who.id, b) : await api.setHuPermission(b);
      setResult(r);
      setChoosing(false);
      await load(true);
      if (r.estado !== "no") toast("ok", r.estado === "activo" ? `«Puedo crear HU» activo en ${r.comprobacion?.proyecto ?? p?.proyecto ?? "tu proyecto"}.` : "Queda pendiente de comprobar.");
      onDone?.(r);
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const label = who ? `Activar a ${who.nombre}` : "Yo puedo crear HU en este proyecto";
  return (
    <div className={`hu-activate ${compact ? "hu-activate--compact" : ""}`}>
      {choosing ? (
        <div className="hu-activate__pick">
          {!projects ? (
            <span className="muted small">
              <Spinner size={12} /> Leyendo tus proyectos de Azure…
            </span>
          ) : (
            <Dropdown
              look="field"
              label="Proyecto de Azure"
              value={picked}
              onChange={setPicked}
              placeholder="Elige el proyecto"
              options={projects.proyectos.map((p) => ({ value: placeKey(p), label: p.proyecto, group: p.organizacion }))}
            />
          )}
          <Button size="sm" variant="primary" icon="check" disabled={!placeOf(picked)} loading={busy} onClick={() => void run(placeOf(picked))}>
            Comprobar en Azure
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setChoosing(false)}>
            Cancelar
          </Button>
        </div>
      ) : (
        <Button size="sm" variant={compact ? "secondary" : "primary"} icon="shield" loading={busy} onClick={() => (place ? void run(place) : setChoosing(true))}>
          {label}
        </Button>
      )}
      {busy && <span className="muted small">Comprobando en Azure sin crear nada…</span>}
      {result && <Outcome r={result} onAskLeader={onAskLeader} />}
    </div>
  );
}

const STATE: Record<HuGrantView["estado"], string> = { activo: "Activo", pendiente: "Pendiente de comprobar" };

/** Lista de proyectos con el permiso, cada uno con «Quitar». */
function Grants({ list, onRemove, busy }: { list: HuGrantView[]; onRemove: (g: HuGrantView) => void; busy: string | null }) {
  if (!list.length) return null;
  return (
    <ul className="hu-grants">
      {list.map((g) => (
        <li key={`${g.org}|${g.proyecto}`}>
          <Icon name={g.estado === "activo" ? "check" : "clock"} size={14} />
          <span>
            <strong>{g.proyecto}</strong> <span className="muted small">· {STATE[g.estado]}</span>
          </span>
          <Button size="sm" variant="ghost" icon="x" loading={busy === `${g.org}|${g.proyecto}`} onClick={() => onRemove(g)}>
            Quitar
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** «Puedo crear HU» de otra persona (líder: su equipo; admin: cualquiera). */
export function PersonHu({ id, nombre, porRol, proyectos, onChanged }: { id: string; nombre: string; porRol: boolean; proyectos: HuGrantView[]; onChanged?: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  if (porRol) return <p className="muted small hu-person">Por su rol ya crea HU en todo proyecto.</p>;
  const remove = async (g: HuGrantView) => {
    setBusy(`${g.org}|${g.proyecto}`);
    try {
      const r = await api.setTeamHuPermission(id, { org: g.org || undefined, proyecto: g.proyecto, quitar: true });
      toast("ok", r.mensaje);
      await load(true);
      onChanged?.();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="hu-person" aria-label={`Puede crear HU: ${nombre}`}>
      <span className="hu-person__title">
        <Icon name="boards" size={14} /> Crea sus HU en
      </span>
      {proyectos.length ? <Grants list={proyectos} busy={busy} onRemove={(g) => void remove(g)} /> : <span className="muted small">Ningún proyecto: se las pide a su líder.</span>}
      <HuActivate compact who={{ id, nombre }} onDone={() => onChanged?.()} />
    </div>
  );
}

/** En los ajustes de Azure: dónde la persona crea sus HU y, para líder y admin, su equipo. */
export function HuPermissionSection({ onAskLeader }: { onAskLeader?: () => void }) {
  const { view, reload } = useHuPermission();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  if (!view) return null;
  const remove = async (g: HuGrantView) => {
    setBusy(`${g.org}|${g.proyecto}`);
    try {
      const r = await api.setHuPermission({ org: g.org || undefined, proyecto: g.proyecto, quitar: true });
      toast("ok", r.mensaje);
      await reload();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="hu-section" aria-label="Crear HU">
      <h4>Crear HU</h4>
      {view.porRol ? (
        <p className="muted small">Por tu rol creas, clonas y refinas HU en todo proyecto (siempre con vista previa y tu aprobación).</p>
      ) : (
        <>
          <p className="muted small">Si en Azure puedes crear tus HU en un proyecto, actívalo: Linky lo comprueba con tu token sin crear nada y desde ahí las creas sin pasar por tu líder.</p>
          <Grants list={view.proyectos} busy={busy} onRemove={(g) => void remove(g)} />
          <HuActivate onAskLeader={onAskLeader} />
        </>
      )}
      {!!view.equipo?.length && (
        <div className="hu-team">
          <h4>Tu equipo</h4>
          {view.equipo.map((p) => (
            <div key={p.id} className="hu-team__row">
              <strong>{p.nombre}</strong>
              <PersonHu id={p.id} nombre={p.nombre} porRol={p.porRol} proyectos={p.proyectos} onChanged={() => void reload()} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
