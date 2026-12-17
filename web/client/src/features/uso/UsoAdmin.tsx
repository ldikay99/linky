/** Topes de uso del asistente y registro de lo que se frenó (solo admin, dentro del panel Inteligencia artificial). */
import { useEffect, useState } from "react";
import { USO_TOPES, formatCount } from "../../../../shared/limits";
import { fieldErrors } from "../../../../shared/schemas";
import { CATEGORIA_LABEL, TOPES, TOPE_LABEL, topesSchema, type Tope, type UsoAdmin as Vista } from "../../../../shared/uso";
import { api } from "../../api";
import { Button, Field, Input, Spinner, useToast } from "../../ui/primitives";

const when = (ms: number) => new Date(ms).toLocaleString("es-CO", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const textos = (t: Vista["topes"]) => Object.fromEntries(TOPES.map((k) => [k, String(t[k])])) as Record<Tope, string>;

export function UsoAdmin({ open }: { open: boolean }) {
  const [vista, setVista] = useState<Vista | null>(null);
  const [draft, setDraft] = useState<Record<Tope, string> | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const ver = (v: Vista) => {
    setVista(v);
    setDraft(textos(v.topes));
    setErrors({});
  };
  useEffect(() => {
    if (open) void api.uso().then(ver, (e: Error) => toast("error", e.message));
  }, [open, toast]);

  if (!vista || !draft) return <Spinner size={16} />;
  const dirty = TOPES.some((k) => draft[k] !== String(vista.topes[k]));
  const save = async () => {
    const v = topesSchema.safeParse(Object.fromEntries(TOPES.map((k) => [k, draft[k].trim() ? Number(draft[k]) : undefined])));
    if (!v.success) return setErrors(fieldErrors(v.error));
    setBusy(true);
    try {
      ver(await api.usoTopes(v.data));
      toast("ok", "Guardado. Rige desde el próximo mensaje.");
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h3 className="platform__title">Topes de uso</h3>
      <form
        className="uso__topes"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {TOPES.map((k) => (
          <Field key={k} label={TOPE_LABEL[k].nombre} hint={`${TOPE_LABEL[k].ayuda} Por defecto: ${formatCount(vista.porDefecto[k])}.`} error={errors[k]}>
            {(id) => <Input id={id} type="number" inputMode="numeric" min={USO_TOPES[k].min} max={USO_TOPES[k].max} value={draft[k]} onChange={(e) => (setDraft({ ...draft, [k]: e.target.value }), setErrors(({ [k]: _, ...rest }) => rest))} />}
          </Field>
        ))}
        <div className="platform__actions">
          <Button variant="primary" icon="check" type="submit" disabled={!dirty} loading={busy}>
            Guardar topes
          </Button>
          <Button variant="ghost" type="button" disabled={busy} onClick={() => (setDraft(textos(vista.porDefecto)), setErrors({}))}>
            Volver a los de por defecto
          </Button>
        </div>
      </form>

      <h3 className="platform__title">Lo que se frenó</h3>
      <p className="muted small">Quién, cuándo, por qué y dónde. El texto no se guarda.</p>
      <ul className="audit-list" aria-label="Lo que se frenó">
        {vista.registro.map((r) => (
          <li key={r.id}>
            <span className="audit-list__at">{when(r.at)}</span>
            <span className="audit-list__action">{CATEGORIA_LABEL[r.categoria]}</span>
            <span className="audit-list__who">{r.quien ?? "cuenta borrada"}</span>
            <span className="audit-list__detail">{r.donde}</span>
          </li>
        ))}
        {!vista.registro.length && <li className="muted small">Nada por ahora.</li>}
      </ul>
    </>
  );
}
