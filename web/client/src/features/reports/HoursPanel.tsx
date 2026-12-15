/**
 * Informe de horas del sprint: Azure DevOps contra Ripor y contra la jornada, por día. Cada persona ve el suyo; el
 * admin además ve el de todas las personas del área (persona × día, con los descuadres resaltados) y lo exporta a CSV.
 * Solo lectura: nada de aquí escribe en Azure ni en Ripor.
 */
import { useCallback, useEffect, useState } from "react";
import { HOURS_ATTENTION, HOURS_STATE_LABEL, formatHours, type HoursDay, type HoursDayState, type HoursPerson, type HoursReport, type TeamHours } from "../../../../shared/hours";
import type { SessionInfo, TeamTag } from "../../../../shared/protocol";
import { canManagePeople, roleCan } from "../../../../shared/roles";
import { api } from "../../api";
import { EmptyState } from "../../ui/brand";
import { Icon } from "../../ui/icons";
import { Button, Field, IconButton, Overlay, Select, Spinner, useToast } from "../../ui/primitives";

/** mine: la persona; squad: su equipo (líder); team: el área (admin). */
type View = "mine" | "squad" | "team";

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const dayNumber = (fecha: string) => Number(fecha.slice(8));
const shortDate = (fecha: string) => `${dayNumber(fecha)} ${MONTHS[Number(fecha.slice(5, 7)) - 1]}`;
const range = (r: HoursReport["sprint"]) => `${shortDate(r.inicio)} a ${shortDate(r.fin)}`;

/** Gravedad visual de un estado: rojo si falta o no cuadra, ámbar si hay que revisar, apagado si no se exige. */
function tone(estado: HoursDayState): "bad" | "warn" | "off" | "ok" {
  if (estado === "falta" || estado === "sin_ripor" || estado === "sin_azure" || estado === "descuadre") return "bad";
  if (HOURS_ATTENTION.has(estado)) return "warn";
  if (estado === "festivo" || estado === "fin de semana" || estado === "futuro") return "off";
  return "ok";
}

function Notes({ report }: { report: HoursReport }) {
  const errors = Object.entries(report.errores ?? {});
  if (!errors.length && !report.avisos.length) return null;
  return (
    <ul className="hours-notes" aria-label="Avisos del informe">
      {errors.map(([source, text]) => (
        <li key={source} className="hours-note hours-note--warn">
          <Icon name="alert" size={14} /> {source === "ripor" ? "Ripor no se pudo leer" : "Azure no se pudo leer"}: {text}
        </li>
      ))}
      {report.avisos
        .filter((a) => !errors.some(([, t]) => a.includes(t)))
        .map((a) => (
          <li key={a} className="hours-note">
            <Icon name="info" size={14} /> {a}
          </li>
        ))}
    </ul>
  );
}

function Totals({ report }: { report: HoursReport }) {
  const t = report.totales;
  const diff = report.fuentes.ripor ? t.diferencia : null;
  return (
    <dl className="hours-totals">
      <div>
        <dt>Esperado hasta hoy</dt>
        <dd>{formatHours(t.esperado)} h</dd>
      </div>
      <div>
        <dt>Azure DevOps</dt>
        <dd>{formatHours(t.azure)} h</dd>
      </div>
      <div>
        <dt>Ripor</dt>
        <dd>{report.fuentes.ripor ? `${formatHours(t.ripor)} h` : "—"}</dd>
      </div>
      <div className={diff !== null && Math.abs(diff) > 0.005 ? "is-bad" : ""}>
        <dt>Diferencia (Azure − Ripor)</dt>
        <dd>{diff === null ? "—" : `${formatHours(diff)} h`}</dd>
      </div>
      <div className={report.diasConDiferencias.length ? "is-warn" : ""}>
        <dt>Días por revisar</dt>
        <dd>{report.diasConDiferencias.length}</dd>
      </div>
    </dl>
  );
}

function DayTable({ days }: { days: HoursDay[] }) {
  return (
    <div className="hours-scroll">
      <table className="hours-table">
        <caption className="sr-only">Horas por día del sprint</caption>
        <thead>
          <tr>
            <th scope="col">Día</th>
            <th scope="col">Esperado</th>
            <th scope="col">Azure</th>
            <th scope="col">Ripor</th>
            <th scope="col">Diferencia</th>
            <th scope="col">Estado</th>
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.fecha} className={`is-${tone(d.estado)}`}>
              <th scope="row">
                {d.dia} {shortDate(d.fecha)}
              </th>
              <td>{d.esperado ? formatHours(d.esperado) : "—"}</td>
              <td>{formatHours(d.azure)}</td>
              <td>{formatHours(d.ripor)}</td>
              <td>{d.diferencia === null || (d.diferencia === 0 && tone(d.estado) === "off") ? "—" : formatHours(d.diferencia)}</td>
              <td>
                <span className={`tag hours-tag hours-tag--${tone(d.estado)}`}>{HOURS_STATE_LABEL[d.estado]}</span>
                {d.festivo && <span className="muted small"> {d.festivo}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MineView({ data }: { data: HoursPerson }) {
  if (data.status === "sin_conectar") {
    return <EmptyState compact size={44} title="Aún no conectas Azure DevOps" text="Conéctalo en Conectores: el informe se arma con tus Tasks del sprint y tus reportes de Ripor." />;
  }
  if (!data.report) return <EmptyState compact size={44} title="No se pudo armar el informe" text={data.error ?? "Intenta de nuevo en unos minutos."} />;
  const r = data.report;
  return (
    <>
      <p className="hours-sprint">
        <strong>{r.sprint.nombre}</strong> · {r.sprint.proyecto} · {range(r.sprint)}
      </p>
      <Notes report={r} />
      <Totals report={r} />
      <DayTable days={r.dias} />
      {!!r.tasks?.length && (
        <section className="hours-tasks" aria-label="Tasks con horas en el sprint">
          <h3>Tasks con horas en el sprint</h3>
          <ul>
            {r.tasks.map((t) => (
              <li key={t.id}>
                <a href={t.url} target="_blank" rel="noreferrer noopener">
                  #{t.id} {t.title}
                </a>
                <span>{formatHours(t.horas)} h</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function TeamView({ data }: { data: TeamHours }) {
  if (!data.people.length) return <EmptyState compact size={44} title="Aún no hay personas" text="Crea cuentas en Personas para ver sus horas aquí." />;
  const withData = data.people.filter((p) => p.report);
  const sum = (pick: (r: HoursReport) => number) => withData.reduce((s, p) => s + pick(p.report!), 0);
  const columns = 5 + data.fechas.length;
  return (
    <>
      <p className="hours-sprint">
        <strong>{data.sprintLabel || "Sin sprint"}</strong> · {data.people.length} persona{data.people.length === 1 ? "" : "s"}
      </p>
      <p className="hours-legend" aria-hidden="true">
        En cada día, arriba Azure y abajo Ripor. <span className="hours-swatch hours-swatch--bad" /> falta o no cuadra <span className="hours-swatch hours-swatch--warn" /> revisar <span className="hours-swatch hours-swatch--off" /> no se exige
      </p>
      <div className="hours-scroll">
        <table className="hours-table hours-table--team">
          <caption className="sr-only">Horas por persona y día del sprint</caption>
          <thead>
            <tr>
              <th scope="col">Persona</th>
              <th scope="col">Esperado</th>
              <th scope="col">Azure</th>
              <th scope="col">Ripor</th>
              <th scope="col">Dif.</th>
              {data.fechas.map((f) => {
                const wd = withData.flatMap((p) => p.report!.dias).find((d) => d.fecha === f)?.dia ?? "";
                return (
                  <th key={f} scope="col" className="hours-day" title={shortDate(f)}>
                    <span>{wd}</span>
                    <span>{dayNumber(f)}</span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {data.people.map((p) =>
              p.report ? (
                <tr key={p.id}>
                  <th scope="row">
                    <span className="hours-who">{p.name || p.email}</span>
                    {p.report.diasConDiferencias.length > 0 && <span className="muted small">{p.report.diasConDiferencias.length} por revisar</span>}
                  </th>
                  <td>{formatHours(p.report.totales.esperado)}</td>
                  <td>{formatHours(p.report.totales.azure)}</td>
                  <td>{p.report.fuentes.ripor ? formatHours(p.report.totales.ripor) : "—"}</td>
                  <td className={p.report.fuentes.ripor && Math.abs(p.report.totales.diferencia) > 0.005 ? "is-bad" : ""}>{p.report.fuentes.ripor ? formatHours(p.report.totales.diferencia) : "—"}</td>
                  {data.fechas.map((f) => {
                    const d = p.report!.dias.find((x) => x.fecha === f);
                    if (!d) return <td key={f} className="hours-cell is-off" />;
                    return (
                      <td key={f} className={`hours-cell is-${tone(d.estado)}`} title={`${p.name || p.email} · ${shortDate(f)}: Azure ${formatHours(d.azure)} h, Ripor ${formatHours(d.ripor)} h, esperado ${formatHours(d.esperado)} h. ${HOURS_STATE_LABEL[d.estado]}.`}>
                        {tone(d.estado) === "off" && !(d.azure || d.ripor) ? (
                          <span className="sr-only">{HOURS_STATE_LABEL[d.estado]}</span>
                        ) : (
                          <>
                            <span>{formatHours(d.azure)}</span>
                            <span>{formatHours(d.ripor)}</span>
                            <span className="sr-only">{HOURS_STATE_LABEL[d.estado]}</span>
                          </>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ) : (
                <tr key={p.id} className="hours-row-off">
                  <th scope="row">
                    <span className="hours-who">{p.name || p.email}</span>
                  </th>
                  <td colSpan={columns - 1}>{p.status === "sin_conectar" ? "Aún no conecta Azure DevOps." : (p.error ?? "No se pudo leer su informe.")}</td>
                </tr>
              ),
            )}
          </tbody>
          {withData.length > 1 && (
            <tfoot>
              <tr>
                <th scope="row">Total</th>
                <td>{formatHours(sum((r) => r.totales.esperado))}</td>
                <td>{formatHours(sum((r) => r.totales.azure))}</td>
                <td>{formatHours(sum((r) => (r.fuentes.ripor ? r.totales.ripor : 0)))}</td>
                <td>{formatHours(sum((r) => (r.fuentes.ripor ? r.totales.diferencia : 0)))}</td>
                <td colSpan={data.fechas.length} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </>
  );
}

/** Quién lleva la etiqueta de su líder en sus HU y Tasks abiertas de Azure. Se lee al pedirlo: consulta Azure en vivo. */
function TeamTags() {
  const [tags, setTags] = useState<TeamTag[] | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const load = async () => {
    setBusy(true);
    try {
      setTags((await api.teamTags()).etiquetas);
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="team-tags" aria-label="Quién etiqueta en Azure">
      <header>
        <h3>Quién etiqueta en Azure</h3>
        <Button size="sm" variant="secondary" icon={tags ? "refresh" : "search"} loading={busy} onClick={() => void load()}>
          {tags ? "Leer de nuevo" : "Consultar"}
        </Button>
      </header>
      {tags?.map((t) => (
        <div key={t.etiqueta} className="team-tag">
          <p>
            <span className="tag">{t.etiqueta}</span>{" "}
            <span className="muted small">{t.personas.length ? `${t.personas.length} persona${t.personas.length === 1 ? "" : "s"} con trabajo abierto` : "Nadie la lleva en su trabajo abierto"}{t.recortado ? " (los 1.000 cambios más recientes)" : ""}</span>
          </p>
          {t.personas.map((p) => (
            <details key={p.correo ?? p.nombre}>
              <summary>
                <span className="hours-who">{p.nombre}</span>
                <span className="muted small">
                  {p.hu} HU · {p.tasks} Task{p.tasks === 1 ? "" : "s"}
                </span>
              </summary>
              <ul>
                {p.items.map((i) => (
                  <li key={i.id}>
                    <a href={i.url} target="_blank" rel="noreferrer">
                      #{i.id}
                    </a>{" "}
                    {i.titulo} <span className="muted small">{i.estado}{i.sprint ? ` · ${i.sprint}` : ""}</span>
                  </li>
                ))}
              </ul>
            </details>
          ))}
          {t.sinEtiquetar.length > 0 && <p className="muted small">De tu equipo, sin la etiqueta: {t.sinEtiquetar.join(", ")}</p>}
        </div>
      ))}
    </section>
  );
}

export function HoursPanel({ open, onClose, session }: { open: boolean; onClose: () => void; session: SessionInfo }) {
  const team = canManagePeople(session.user, session.tenancy);
  // Un líder (modo multi): las personas a su cargo, solo ellas. Un admin ve a todas en «Área».
  const squad = !team && session.tenancy === "multi" && roleCan(session.user.role).teamView;
  const [view, setView] = useState<View>("mine");
  const [sprint, setSprint] = useState("");
  const [mine, setMine] = useState<HoursPerson | null>(null);
  const [area, setArea] = useState<TeamHours | null>(null);
  const [loading, setLoading] = useState(false);
  const toast = useToast();

  const load = useCallback(
    async (force: boolean) => {
      setLoading(true);
      try {
        if (view === "team") setArea(await api.teamHours(sprint, force));
        else if (view === "squad") setArea(await api.squadHours(sprint, force));
        else setMine(await api.myHours(sprint, force));
      } catch (e) {
        toast("error", (e as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [view, sprint, toast],
  );

  useEffect(() => {
    if (open) void load(false);
  }, [open, load]);

  const many = view !== "mine";
  const sprints = (many ? area?.sprintsDisponibles : mine?.report?.sprintsDisponibles) ?? [];
  const options = [{ value: "", label: "Sprint actual" }, ...sprints.map((s) => ({ value: s.nombre, label: `${s.nombre}${s.actual ? " (actual)" : ""}` }))];
  const current = many ? area : mine;

  return (
    <Overlay open={open} onClose={onClose} kind="viewer" label="Informe de horas">
      <div className="sheet">
        <header className="sheet__head">
          <div>
            <h2>Informe de horas</h2>
            <p className="sheet__sub">
              <Icon name="clock" size={13} /> Horas de Azure DevOps y de Ripor por día del sprint, contra la jornada. Solo lectura.
            </p>
          </div>
          <div className="sheet__actions">
            <IconButton icon="refresh" label="Leer de nuevo" side="bottom" onClick={() => void load(true)} disabled={loading} />
            <IconButton icon="x" label="Cerrar" side="bottom" onClick={onClose} />
          </div>
        </header>
        {(team || squad) && (
          <div className="people-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={view === "mine"} className={view === "mine" ? "is-active" : ""} onClick={() => setView("mine")}>
              Mi informe
            </button>
            {squad && (
              <button type="button" role="tab" aria-selected={view === "squad"} className={view === "squad" ? "is-active" : ""} onClick={() => (setArea(null), setView("squad"))}>
                Mi equipo
              </button>
            )}
            {team && (
              <button type="button" role="tab" aria-selected={view === "team"} className={view === "team" ? "is-active" : ""} onClick={() => (setArea(null), setView("team"))}>
                Área
              </button>
            )}
          </div>
        )}
        <div className="hours-bar">
          <Field label="Sprint">{(id) => <Select id={id} value={sprint} onChange={setSprint} options={options} />}</Field>
          {view === "team" && (
            <a className="btn btn--secondary btn--md" href={api.teamHoursCsvUrl(sprint)} download>
              <Icon name="download" size={17} />
              <span>Exportar CSV</span>
            </a>
          )}
        </div>
        <div className="sheet__body hours-body" aria-busy={loading}>
          {loading && !current ? (
            <div className="center pad">
              <Spinner size={20} />
              <span className="muted small">{many ? "Leyendo las horas de cada persona. Puede tardar un minuto." : "Leyendo tus horas de Azure y Ripor."}</span>
            </div>
          ) : many ? (
            area && (
              <>
                <TeamView data={area} />
                <TeamTags key={view} />
              </>
            )
          ) : (
            mine && <MineView data={mine} />
          )}
          {loading && current && (
            <p className="muted small hours-loading" role="status">
              <Spinner size={13} /> Actualizando…
            </p>
          )}
        </div>
      </div>
    </Overlay>
  );
}
