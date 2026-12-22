/**
 * «Reglas para la IA» de una automatización que usa IA: qué sabe, qué puede tocar y qué formato sigue. El líder las escribe; su
 * equipo las ve sin poder cambiarlas (`readOnly`). La IA las recibe tal cual, separadas de lo que escribe la persona.
 */
import type { ReactNode } from "react";
import { AI_CAN, type AiRules } from "../../../../shared/work";
import { Icon } from "../../ui/icons";
import { Field, Input, Switch, TextArea } from "../../ui/primitives";

type Can = keyof typeof AI_CAN;
const FORMAT: Array<{ key: Exclude<keyof AiRules["formato"], "feature">; label: string; placeholder: string; long?: boolean }> = [
  { key: "tituloHu", label: "Título de la HU", placeholder: "HU_<consecutivo>_<TIPO>_<CECO>_<NOMBRE>: que diga QUÉ se desarrolla", long: true },
  { key: "ceco", label: "CECO", placeholder: "242" },
  { key: "descripcionHu", label: "Descripción de la HU", placeholder: "Qué se necesita, para qué y cómo se sabrá que quedó listo", long: true },
  { key: "tituloTask", label: "Título de cada Task", placeholder: "Lo que se entrega ese día, en pocas palabras", long: true },
  { key: "hoja", label: "Filas de la hoja del plan", placeholder: "Una fila por Task bajo el Hito de su HU", long: true },
];

/** Las reglas para editarlas (líder) o leerlas (su equipo). `extra`: campos de la automatización que también son formato (sprint, etiquetas). */
export function AiRulesFields({ value, onChange, readOnly, extra, solicitud }: { value: AiRules; onChange?: (r: AiRules) => void; readOnly?: boolean; extra?: ReactNode; /** Atender solicitudes: puede crear y clonar HU, crear Tasks y pestañas. */ solicitud?: boolean }) {
  const set = (patch: Partial<AiRules>) => onChange?.({ ...value, ...patch });
  // Al atender solicitudes todo espera el permiso del líder: solo se elige lo de la pestaña.
  const can: Can[] = solicitud ? ["pestana"] : ["crearHu", "crearTask"];
  if (readOnly) return <AiRulesView value={value} extra={extra} solicitud={solicitud} />;
  return (
    <section className="ai-rules" aria-label="Reglas para la IA">
      <header>
        <h4>
          <Icon name="shield" size={15} /> Reglas para la IA
        </h4>
        <p className="field__hint">La IA las sigue. Quien te escribe las ve, sin poder cambiarlas.</p>
      </header>
      <Field label="Qué sabe" hint="El contexto del área: proyectos, clientes, cómo trabaja el equipo. La IA no se lo pregunta a la persona.">
        {(id) => <TextArea id={id} rows={3} maxLength={4000} value={value.contexto} onChange={(e) => set({ contexto: e.target.value })} />}
      </Field>
      <div className="field">
        <span className="field__label">{solicitud ? "Además" : "Qué puede tocar"}</span>
        <div className="ai-rules__can">
          {can.map((k) => (
            <Switch key={k} checked={value.puede[k]} onChange={(v) => set({ puede: { ...value.puede, [k]: v } })} label={AI_CAN[k]} />
          ))}
        </div>
        {!solicitud && (
          <p className="field__hint">
            <Icon name="lock" size={12} /> Nunca borra nada.
          </p>
        )}
      </div>
      <div className="field">
        <span className="field__label">Formato a seguir</span>
        <div className="form-grid">
          {FORMAT.filter((x) => solicitud || x.key !== "hoja").map((x) => (
            <Field key={x.key} label={x.label}>
              {(id) => <Input id={id} maxLength={x.key === "ceco" ? 20 : 1000} placeholder={x.placeholder} value={value.formato[x.key]} onChange={(e) => set({ formato: { ...value.formato, [x.key]: e.target.value } })} />}
            </Field>
          ))}
          {solicitud && (
            <Field label="Feature" hint="Número de la Feature bajo la que van las HU nuevas.">
              {(id) => <Input id={id} inputMode="numeric" placeholder="590001" value={value.formato.feature ?? ""} onChange={(e) => set({ formato: { ...value.formato, feature: /^\d+$/.test(e.target.value.trim()) ? Number(e.target.value.trim()) : null } })} />}
            </Field>
          )}
        </div>
        {extra}
      </div>
    </section>
  );
}

/** Solo lectura: lo que su equipo ve. */
export function AiRulesView({ value, extra, solicitud = true }: { value: AiRules; extra?: ReactNode; solicitud?: boolean }) {
  const can = (["crearHu", "crearTask"] as Can[]).filter((k) => value.puede[k]);
  const f = value.formato;
  const rows = [...FORMAT.map((x) => [x.label, f[x.key]] as const), ["Feature", f.feature ? `#${f.feature}` : ""] as const].filter(([, v]) => v);
  return (
    <section className="ai-rules ai-rules--view" aria-label="Reglas para la IA">
      <dl>
        {value.contexto && (
          <>
            <dt>Qué sabe</dt>
            <dd>{value.contexto}</dd>
          </>
        )}
        <dt>Qué puede tocar</dt>
        <dd>{solicitud ? "Deja todo listo; en Azure queda cuando el líder lo aprueba." : `${can.length ? can.map((k) => AI_CAN[k]).join(" · ") : "Nada por su cuenta"}. Nunca borra nada.`}</dd>
        {rows.map(([k, v]) => (
          <div key={k} className="ai-rules__row">
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {extra}
    </section>
  );
}
