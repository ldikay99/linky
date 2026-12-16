/** Todos los proyectos de todas las organizaciones conectadas: qué tiene la persona en cada uno y lo que le falta entregar. */
import type { AzureProjects, AzureRow } from "../../../../shared/protocol";
import { EmptyState } from "../../ui/brand";
import { Icon } from "../../ui/icons";
import { dayName, isLate, kindOf, PHASE, placeKey } from "./lib";

type Props = { data: AzureProjects; onOpen: (place: string, row?: AzureRow) => void };

export function Projects({ data, onOpen }: Props) {
  const orgs = [...new Set(data.proyectos.map((p) => p.organizacion))];
  const withWork = data.proyectos.filter((p) => data.pendientes.some((r) => r.org === p.org && r.proyecto === p.proyecto));
  return (
    <div className="az-projects">
      {data.errores.map((e) => (
        <p key={e.organizacion} className="hours-note hours-note--warn">
          <Icon name="alert" size={14} /> No se pudo leer {e.organizacion}: {e.error}
        </p>
      ))}
      {orgs.map((org) => (
        <section key={org} aria-label={`Proyectos de ${org}`}>
          <h3>{org}</h3>
          <ul className="az-projects__grid">
            {data.proyectos
              .filter((p) => p.organizacion === org)
              .map((p) => (
                <li key={placeKey(p)}>
                  <button type="button" className="az-project" onClick={() => onOpen(p.propio ? "" : placeKey(p))}>
                    <strong>{p.proyecto}</strong>
                    <span className="az-project__n">
                      <b>{p.abiertas}</b> por entregar
                      {p.atrasadas > 0 && <span className="az-prog__late"> · {p.atrasadas} atrasada{p.atrasadas === 1 ? "" : "s"}</span>}
                    </span>
                    <span className="muted small">{p.total ? `${p.total} a tu nombre en total` : "Nada a tu nombre"}</span>
                  </button>
                </li>
              ))}
          </ul>
        </section>
      ))}
      <section aria-label="Lo que tienes por entregar">
        <h3>Lo que tienes por entregar</h3>
        {!withWork.length && <EmptyState compact size={40} title="No tienes nada por entregar" />}
        {withWork.map((p) => (
          <div key={placeKey(p)} className="az-hu">
            <p className="az-group__note">
              {p.proyecto} <span className="muted">· {p.organizacion}</span>
            </p>
            {data.pendientes
              .filter((r) => r.org === p.org && r.proyecto === p.proyecto)
              .map((r) => (
                <div key={r.id} className="az-item">
                  <button type="button" className="az-item__main" onClick={() => onOpen(p.propio ? "" : placeKey(p), r)}>
                    <span className="az-item__title">{r.titulo}</span>
                    <span className="az-item__meta">
                      <span className="az-kind">{kindOf(r)}</span> #{r.id} · {r.sprint}
                    </span>
                  </button>
                  <span className={`az-projects__day small ${isLate(r) ? "az-prog__late" : ""}`}>{r.entrega ? dayName(r.entrega) : "Sin día"}</span>
                  <span className="az-projects__state small">
                    <span className={`opt__dot opt__dot--${r.fase}`} /> {PHASE[r.fase]}
                  </span>
                </div>
              ))}
          </div>
        ))}
      </section>
    </div>
  );
}
