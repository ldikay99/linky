/**
 * Qué repos cuentan como evidencia del día. Los personales se marcan «No usar como evidencia»: Linky no los lee ni los muestra
 * (ni al revisar el día ni al proponer horas). Es la misma regla que fija el asistente cuando la persona lo dice en el chat.
 */
import { useCallback, useEffect, useState } from "react";
import { LIMITS } from "../../../../shared/schemas";
import { api, type EvidenceRules } from "../../api";
import { Icon } from "../../ui/icons";
import { Button, IconButton, Input, useToast } from "../../ui/primitives";

export function useEvidence() {
  const [rules, setRules] = useState<EvidenceRules | null>(null);
  const toast = useToast();
  const load = useCallback(async () => {
    try {
      setRules((await api.devEvidence()).data);
    } catch {
      setRules({ noUsarComoEvidencia: [], soloEstosComoEvidencia: [], nota: "" });
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const change = async (c: { exclude: string } | { include: string } | { all: true }, done: string) => {
    try {
      setRules((await api.setDevEvidence(c)).data);
      toast("ok", done);
      return true;
    } catch (e) {
      toast("error", (e as Error).message);
      return false;
    }
  };
  return { rules, change, reload: load };
}

/** La lista de repos que no cuentan, para agregar o quitar cualquiera (también de GitHub, donde no se vinculan uno a uno). */
export function EvidenceRepos({ evidence }: { evidence: ReturnType<typeof useEvidence> }) {
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const { rules, change } = evidence;
  if (!rules) return null;
  const off = rules.noUsarComoEvidencia;
  const only = rules.soloEstosComoEvidencia;
  const add = async () => {
    const repo = name.trim();
    if (!repo) return;
    setSaving(true);
    if (await change({ exclude: repo }, `${repo} ya no se usa como evidencia.`)) setName("");
    setSaving(false);
  };
  return (
    <section className="evidence" aria-label="Repos que no cuentan como evidencia">
      <h4 className="evidence__title">No usar como evidencia</h4>
      <p className="login-action__hint">Repos personales o de práctica: Linky no los lee ni los muestra al revisar tu día. Escribe su nombre o «dueño/nombre».</p>
      {only.length > 0 && (
        <p className="evidence__only">
          <Icon name="info" size={14} />
          <span>De GitHub solo cuentan: {only.join(", ")}.</span>
          <Button size="sm" variant="ghost" onClick={() => void change({ all: true }, "Todos tus repos vuelven a contar como evidencia.")}>
            Que cuenten todos
          </Button>
        </p>
      )}
      {off.length > 0 && (
        <ul className="dev__list">
          {off.map((r) => (
            <li key={r}>
              <Icon name="branch" size={15} />
              <span className="dev__name">{r}</span>
              <IconButton icon="x" size="sm" label={`Volver a usar ${r} como evidencia`} onClick={() => void change({ include: r }, `${r} vuelve a contar como evidencia.`)} />
            </li>
          ))}
        </ul>
      )}
      <form
        className="evidence__add"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="p. ej. mi-usuario/proyecto-personal" aria-label="Repo que no cuenta como evidencia" spellCheck={false} maxLength={LIMITS.pathChars} />
        <Button type="submit" size="sm" loading={saving} disabled={!name.trim()}>
          No usar
        </Button>
      </form>
    </section>
  );
}
