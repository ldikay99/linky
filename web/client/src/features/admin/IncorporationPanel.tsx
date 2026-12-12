/**
 * Personas → Incorporación (solo admin): cómo va cada persona del área. Resumen arriba y una fila por persona con sus
 * herramientas, su primer registro, los recordatorios y el siguiente paso. Solo estados: nunca tokens ni registros.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { AdminIncorporation, IncorporationReport, IncorporationTool } from "../../../../shared/protocol";
import { api } from "../../api";
import { EmptyState } from "../../ui/brand";
import { Button, Spinner, useToast } from "../../ui/primitives";

const STATE: Record<IncorporationTool, string> = { connected: "conectado", missing: "falta", unknown: "sin leer" };

function Chip({ tone, children }: { tone: "ok" | "warn" | "off"; children: ReactNode }) {
  return <span className={`tag ${tone === "warn" ? "tag--warn" : `onb-chip onb-chip--${tone}`}`}>{children}</span>;
}

/** Una herramienta: nombre corto con su estado en el color y, para lector de pantalla, en texto. */
function ToolChip({ name, state, optional }: { name: string; state: IncorporationTool; optional?: boolean }) {
  const tone = state === "connected" ? "ok" : state === "missing" && !optional ? "warn" : "off";
  return (
    <Chip tone={tone}>
      {name}
      <span className="sr-only">: {STATE[state]}</span>
    </Chip>
  );
}

function Row({ p }: { p: AdminIncorporation }) {
  return (
    <tr>
      <th scope="row">
        <span className="hours-who">{p.name || p.email || "(sin nombre)"}</span>
        <span className="muted small">{p.email ?? "sin correo"}</span>
        <span className="onb-next">{p.complete ? "Incorporación completa." : p.nextStep}</span>
      </th>
      <td>
        <span className="onb-tools">
          <ToolChip name="Azure" state={p.tools.azure} />
          <ToolChip name="Google" state={p.tools.google} />
          <ToolChip name="Ripor" state={p.tools.ripor} />
          <ToolChip name="Chat" state={p.tools.chat} optional />
        </span>
      </td>
      <td>
        <Chip tone={p.firstRegistration ? "ok" : "warn"}>{p.firstRegistration ? "Hecho" : "Pendiente"}</Chip>
      </td>
      <td>
        <Chip tone={p.reminders ? "ok" : "warn"}>{p.reminders ? "Activos" : "Apagados"}</Chip>
      </td>
    </tr>
  );
}

export function IncorporationPanel({ active }: { active: boolean }) {
  const [data, setData] = useState<IncorporationReport | null>(null);
  const [loading, setLoading] = useState(false);
  const toast = useToast();

  const load = useCallback(
    async (force: boolean) => {
      setLoading(true);
      try {
        setData(await api.incorporation(force));
      } catch (e) {
        setData((cur) => cur ?? { generatedAt: Date.now(), summary: { total: 0, complete: 0, inProgress: 0 }, people: [] });
        toast("error", (e as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [toast],
  );

  useEffect(() => {
    if (active) void load(false);
  }, [active, load]);

  if (data === null)
    return (
      <div className="center pad">
        <Spinner size={20} />
      </div>
    );
  const { summary } = data;
  return (
    <>
      <div className="onb-summary">
        <p role="status">
          <strong>
            {summary.complete} de {summary.total}
          </strong>{" "}
          {summary.total === 1 ? "persona" : "personas"} con la incorporación completa
          {summary.inProgress > 0 && ` · ${summary.inProgress} en curso`}
        </p>
        <Button size="sm" icon="refresh" loading={loading} onClick={() => void load(true)}>
          Actualizar
        </Button>
      </div>
      {data.people.length === 0 ? (
        <EmptyState compact size={44} title="Sin personas" text="Aquí ves cómo va la incorporación de cada persona: herramientas conectadas, primer registro y siguiente paso. Nunca tokens ni el contenido de sus registros." />
      ) : (
        <div className="hours-scroll">
          <table className="hours-table onb-table">
            <caption className="sr-only">Incorporación por persona</caption>
            <thead>
              <tr>
                <th scope="col">Persona y siguiente paso</th>
                <th scope="col" title="Azure DevOps, Google, Ripor y Chat (opcional)">
                  Herramientas
                </th>
                <th scope="col">Primer registro</th>
                <th scope="col">Recordatorios</th>
              </tr>
            </thead>
            <tbody>
              {data.people.map((p) => (
                <Row key={p.userId} p={p} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
