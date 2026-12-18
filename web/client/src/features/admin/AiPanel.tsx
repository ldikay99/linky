/**
 * Inteligencia artificial (solo admin): varias conexiones por proveedor (cada una con su nombre, su llave, su modelo, su
 * prueba, su saldo y su consumo). Las acciones son las mismas en todas: Agregar, Editar (se prueba antes de reemplazar la
 * llave), Hacer principal y Quitar. La principal responde y las demás respaldan en orden. También: qué usa cada tarea en
 * toda la plataforma sin reiniciar y el consumo por persona. El servidor vuelve a validar el rol en cada ruta.
 */
import { useCallback, useEffect, useState } from "react";
import {
  AI_LABEL,
  AI_PROVIDERS,
  AI_PURPOSE_LABEL,
  AI_MSG,
  aiConnectSchema,
  hasCap,
  type AiAdminView,
  type AiBalance,
  type AiCapability,
  type AiConnectionView,
  type AiProvider,
  type AiRoute,
  type AiSettings,
  type AiUsageReport,
} from "../../../../shared/ai";
import { fieldErrors } from "../../../../shared/schemas";
import { api } from "../../api";
import { Icon } from "../../ui/icons";
import { UsoAdmin } from "../uso/UsoAdmin";
import { Button, Field, IconButton, Input, Overlay, SecretInput, Select, Spinner, Switch, TextArea, useConfirm, useToast } from "../../ui/primitives";

const CAP: Record<AiCapability, string> = { vision: "Lee imágenes", pdf: "Lee PDF", embed: "Vectores", dictation: "Dictado", balance: "Saldo" };
const num = (n: number) => n.toLocaleString("es-CO");
const when = (ms: number) => new Date(ms).toLocaleString("es-CO", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const money = (n: number, currency: string) => `${n.toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;

function RouteLine({ route }: { route: AiRoute }) {
  return route.provider ? (
    <p className="ai-route">
      <Icon name="check" size={14} /> Ahora: <strong>{route.name ?? AI_LABEL[route.provider] ?? route.provider}</strong>
      {route.model ? <span className="muted"> · {route.model}</span> : null}
    </p>
  ) : (
    <p className="ai-route ai-route--b">
      <Icon name="info" size={14} /> Plan B: {route.fallback}
    </p>
  );
}

/** Agregar una conexión nueva de un proveedor o editar una que ya existe (la llave vacía conserva la guardada). */
function ConnectionForm({ provider, existing, onDone, onCancel }: { provider: AiProvider; existing?: AiConnectionView; onDone: (v: AiAdminView, message: string) => void; onCancel: () => void }) {
  const [name, setName] = useState(existing?.name ?? "");
  const [key, setKey] = useState("");
  const [credentials, setCredentials] = useState("");
  const [location, setLocation] = useState(existing?.location ?? "us-central1");
  const [model, setModel] = useState(existing?.model ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const vertex = provider === "vertex";
  const secretField = vertex ? "credentials" : "key";

  const save = async () => {
    const fresh = vertex ? credentials.trim() : key.trim();
    if (!existing && !fresh) return setErrors({ [secretField]: vertex ? AI_MSG.vertexJson : AI_MSG.keyRequired });
    const input = {
      ...(name.trim() ? { name } : {}),
      ...(fresh ? (vertex ? { credentials } : { key }) : {}),
      ...(vertex && (!existing || location !== existing.location) ? { location } : {}),
      ...(existing && model && model !== existing.model ? { model } : {}),
    };
    const v = aiConnectSchema.safeParse(input);
    if (!v.success) return setErrors(fieldErrors(v.error));
    setErrors({});
    setBusy(true);
    try {
      const r = existing ? await api.aiEdit(existing.id, v.data) : await api.aiAdd({ ...v.data, provider });
      setKey("");
      setCredentials("");
      onDone(r.view, r.message);
    } catch (e) {
      setErrors({ [fresh ? secretField : "name"]: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="ai-connect"
      aria-label={existing ? `Editar ${existing.name}` : `Agregar conexión de ${AI_LABEL[provider]}`}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      noValidate
    >
      <Field label="Nombre" hint={`Cómo la reconoces en el panel (por ejemplo «Producción» o «Pruebas»). Si lo dejas vacío, se llama ${AI_LABEL[provider]}.`} error={errors.name}>
        {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />}
      </Field>
      {vertex ? (
        <>
          <Field
            label="JSON de la cuenta de servicio"
            hint={existing ? "Déjalo vacío para conservar el guardado. Si lo cambias, se prueba antes de reemplazarlo." : "Google Cloud › IAM › Cuentas de servicio › Claves. Se guarda cifrado."}
            error={errors.credentials}
          >
            {(id) => <TextArea id={id} rows={4} value={credentials} spellCheck={false} onChange={(e) => setCredentials(e.target.value)} placeholder='{"type": "service_account", …}' />}
          </Field>
          <Field label="Región" error={errors.location}>
            {(id) => <Input id={id} value={location} onChange={(e) => setLocation(e.target.value)} />}
          </Field>
        </>
      ) : (
        <Field
          label={`Llave de ${AI_LABEL[provider]}`}
          hint={existing ? "Déjala vacía para conservar la guardada. Si la cambias, se prueba antes de reemplazarla." : "Se prueba con el proveedor al guardarla y se guarda cifrada. No se vuelve a mostrar."}
          error={errors.key}
        >
          {(id) => <SecretInput id={id} value={key} onChange={setKey} placeholder={existing ? "Sin cambios" : "Pega la llave aquí"} />}
        </Field>
      )}
      {existing && (
        <Field label="Modelo de conversación" error={errors.model}>
          {(id) => <Select id={id} value={model} onChange={setModel} options={existing.models.map((m) => ({ value: m, label: m }))} />}
        </Field>
      )}
      <div className="ai-connect__actions">
        <Button variant="primary" icon="shield" type="submit" loading={busy}>
          {existing ? "Guardar" : "Agregar"}
        </Button>
        <Button variant="ghost" type="button" onClick={onCancel} disabled={busy}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}

export function AiPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [view, setView] = useState<AiAdminView | null>(null);
  const [draft, setDraft] = useState<AiSettings | null>(null);
  /** Qué formulario está abierto: agregar de un proveedor, o editar una conexión por su id. */
  const [form, setForm] = useState<{ add: AiProvider } | { edit: string } | null>(null);
  const [newProvider, setNewProvider] = useState<AiProvider>("gemini");
  const [balances, setBalances] = useState<AiBalance[] | null>(null);
  const [usage, setUsage] = useState<AiUsageReport | null>(null);
  const [days, setDays] = useState<"7" | "30" | "90">("30");
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();
  const confirm = useConfirm();

  const apply = useCallback((v: AiAdminView) => {
    setView(v);
    setDraft(v.settings);
  }, []);

  const loadBalances = useCallback(() => {
    setBalances(null);
    void api.aiBalance().then(setBalances, (e: Error) => (setBalances([]), toast("error", e.message)));
  }, [toast]);

  useEffect(() => {
    if (!open) return;
    void api.aiAdmin().then(apply, (e: Error) => toast("error", e.message));
    loadBalances();
  }, [open, apply, loadBalances, toast]);

  useEffect(() => {
    if (open) void api.aiUsage(Number(days)).then(setUsage, (e: Error) => toast("error", e.message));
  }, [open, days, toast]);

  const run = async (label: string, fn: () => Promise<{ view: AiAdminView; message?: string; ok?: boolean }>) => {
    setBusy(label);
    try {
      const r = await fn();
      apply(r.view);
      if (r.message) toast(r.ok === false ? "error" : "ok", r.message);
      loadBalances();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (!view || !draft) {
    return (
      <Overlay open={open} onClose={onClose} kind="sheet" label="Inteligencia artificial">
        <div className="center pad">
          <Spinner size={20} />
        </div>
      </Overlay>
    );
  }

  const connected = [...new Set(view.connections.map((c) => c.provider))];
  const able = (cap: AiCapability) => connected.filter((p) => hasCap(p, cap)).map((p) => ({ value: p as string, label: AI_LABEL[p] }));
  const dirty = JSON.stringify(draft) !== JSON.stringify(view.settings);
  const backupAt = (id: string) => view.routes.backup.findIndex((b) => b.id === id) + 1;
  const balanceOf = (id: string) => balances?.find((b) => b.id === id);
  const usageOf = (id: string) => usage?.connections.find((c) => c.id === id);
  const done = (v: AiAdminView, message: string) => {
    apply(v);
    setForm(null);
    toast("ok", message);
    loadBalances();
  };

  return (
    <Overlay open={open} onClose={onClose} kind="sheet" label="Inteligencia artificial">
      <div className="sheet">
        <header className="sheet__head">
          <div>
            <h2>Inteligencia artificial</h2>
            <p className="sheet__sub">
              <Icon name="shield" size={13} /> Solo administración. Las llaves se guardan cifradas y no se vuelven a mostrar.
            </p>
          </div>
          <div className="sheet__actions">
            <IconButton icon="x" label="Cerrar" side="bottom" onClick={onClose} />
          </div>
        </header>
        <div className="sheet__body ai">
          {view.problem && (
            <p className="ai-note platform__bad">
              <Icon name="alert" size={14} /> {view.problem}
            </p>
          )}
          {view.source === "env" && view.env && (
            <p className="ai-note">
              <Icon name="info" size={14} /> Hoy responde <strong>{AI_LABEL[view.env.provider as AiProvider] ?? view.env.provider}</strong> ({view.env.model}), configurado en el servidor. Si agregas una conexión aquí,
              pasa a mandar lo que elijas en este panel.
            </p>
          )}

          <h3 className="platform__title">
            Conexiones{" "}
            <IconButton icon="refresh" size="sm" label="Actualizar saldo" onClick={loadBalances} />
          </h3>
          <p className="muted small">La principal responde primero; las demás, de respaldo en este orden, si falla por saldo, cuota o conexión.</p>
          <ul className="ai-providers">
            {view.connections.map((p) => {
              const isMain = view.main === p.id;
              const bal = balanceOf(p.id);
              const used = usageOf(p.id);
              return (
                <li key={p.id} className={`ai-provider is-on`} aria-label={p.name}>
                  <div className="ai-provider__head">
                    <div>
                      <strong>{p.name}</strong>
                      {isMain ? <span className="tag">Principal</span> : backupAt(p.id) > 0 ? <span className="tag tag--soft">Respaldo {backupAt(p.id)}</span> : null}
                      <span className="tag tag--soft">{p.label}</span>
                      <div className="ai-provider__caps">
                        {(["vision", "pdf", "embed", "dictation", "balance"] as const)
                          .filter((c) => hasCap(p.provider, c))
                          .map((c) => (
                            <span key={c} className="tag tag--soft">
                              {CAP[c]}
                            </span>
                          ))}
                      </div>
                    </div>
                  </div>
                  <div className="ai-provider__body">
                    <p className="small">
                      Llave: <code>{p.keyHint}</code>
                      {p.location ? <span className="muted"> · {p.location}</span> : null}
                      <span className="muted"> · {p.model}</span>
                    </p>
                    {p.test && (
                      <p className={`small ${p.test.ok ? "platform__ok" : "platform__bad"}`}>
                        <Icon name={p.test.ok ? "check" : "alert"} size={13} /> {p.test.message} <span className="muted">· probada {when(p.test.at)}</span>
                      </p>
                    )}
                    <div className="ai-provider__meter small" aria-label={`Saldo y consumo de ${p.name}`}>
                      {balances === null ? (
                        <Spinner size={12} />
                      ) : bal?.balances.length ? (
                        bal.balances.map((x) => (
                          <span key={x.currency} className={bal.available ? "platform__ok" : "platform__bad"}>
                            Saldo {money(x.total, x.currency)}
                            {bal.available === false ? " · sin saldo disponible" : ""}
                          </span>
                        ))
                      ) : (
                        <span className="muted">Saldo: {bal?.message ?? "sin dato"}</span>
                      )}
                      <span className="muted"> · Consumo {days} días: {used ? `${num(used.calls)} ${used.calls === 1 ? "llamada" : "llamadas"}, ${num(used.inputTokens + used.outputTokens)} tokens` : "sin uso"}</span>
                    </div>
                    <div className="ai-provider__actions">
                      <Button size="sm" icon="refresh" loading={busy === `test:${p.id}`} onClick={() => void run(`test:${p.id}`, () => api.aiTest(p.id))}>
                        Probar de nuevo
                      </Button>
                      <Button size="sm" variant="ghost" icon="pencil" aria-label={`Editar ${p.name}`} onClick={() => setForm("edit" in (form ?? {}) && (form as { edit: string }).edit === p.id ? null : { edit: p.id })}>
                        Editar
                      </Button>
                      {!isMain && (
                        <Button size="sm" variant="ghost" icon="check" aria-label={`Hacer principal a ${p.name}`} loading={busy === `main:${p.id}`} onClick={() => void run(`main:${p.id}`, () => api.aiMain(p.id))}>
                          Hacer principal
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="danger"
                        icon="trash"
                        aria-label={`Quitar ${p.name}`}
                        onClick={async () => {
                          const ok = await confirm({ title: `Quitar ${p.name}`, message: "Se borra su llave de Linky. Si era la principal, pasa a ser principal la siguiente; las tareas que la usaban siguen con otra conexión o con su plan B.", confirmLabel: "Quitar", tone: "danger" });
                          if (ok) await run(`rm:${p.id}`, () => api.aiRemove(p.id));
                        }}
                      >
                        Quitar
                      </Button>
                    </div>
                  </div>
                  {"edit" in (form ?? {}) && (form as { edit: string }).edit === p.id && <ConnectionForm provider={p.provider} existing={p} onCancel={() => setForm(null)} onDone={done} />}
                </li>
              );
            })}
          </ul>
          {view.connections.length === 0 && <p className="muted small">Aún no hay conexiones. Agrega la primera con la llave de un proveedor.</p>}
          <div className="ai-add">
            <span className="small">Otra conexión de</span>
            <Select value={newProvider} onChange={(v) => setNewProvider(v as AiProvider)} options={AI_PROVIDERS.map((id) => ({ value: id as string, label: AI_LABEL[id] }))} />
            <Button size="sm" icon="plus" onClick={() => setForm({ add: newProvider })}>
              Agregar
            </Button>
          </div>
          {form && "add" in form && <ConnectionForm key={form.add} provider={form.add} onCancel={() => setForm(null)} onDone={done} />}

          <h3 className="platform__title">Qué usa cada tarea</h3>
          {connected.length === 0 ? (
            <p className="muted small">Agrega al menos una conexión para elegir qué usa cada tarea.</p>
          ) : (
            <div className="ai-tasks">
              <section className="platform__card">
                <h3>Conversación</h3>
                <Switch checked={draft.fallback} onChange={(fallback) => setDraft({ ...draft, fallback })} label="Si falla, seguir con las demás conexiones, en su orden" />
                <RouteLine route={view.routes.chat} />
                {view.routes.backup.length > 0 && <p className="muted small">Respaldo: {view.routes.backup.map((b) => b.name).join(", ")}</p>}
                <p className="muted small">La principal se cambia con «Hacer principal» en su conexión.</p>
              </section>
              <section className="platform__card">
                <h3>Leer imágenes y documentos</h3>
                <Select value={draft.vision as string} onChange={(v) => setDraft({ ...draft, vision: v as AiSettings["vision"] })} options={[{ value: "auto", label: "Automático (el mejor conectado)" }, ...able("vision"), { value: "none", label: "Solo el texto que extrae Linky" }]} />
                <RouteLine route={view.routes.vision} />
              </section>
              <section className="platform__card">
                <h3>Memoria (buscar lo conversado)</h3>
                <Select value={draft.embed as string} onChange={(v) => setDraft({ ...draft, embed: v as AiSettings["embed"] })} options={[{ value: "auto", label: "Automático (el mejor conectado)" }, ...able("embed"), { value: "none", label: "Solo búsqueda por palabras" }]} />
                <RouteLine route={view.routes.embed} />
              </section>
              <section className="platform__card">
                <h3>Dictado</h3>
                <Select value={draft.dictation as string} onChange={(v) => setDraft({ ...draft, dictation: v as AiSettings["dictation"] })} options={[{ value: "auto", label: "Automático (el mejor conectado)" }, ...able("dictation"), { value: "browser", label: "Dictado del navegador" }]} />
                <RouteLine route={view.routes.dictation} />
              </section>
            </div>
          )}
          {connected.length > 0 && (
            <div className="platform__actions">
              <Button variant="primary" icon="check" disabled={!dirty} loading={busy === "settings"} onClick={() => void run("settings", () => api.aiSettings({ ...draft, chat: draft.chat ?? connected[0] }))}>
                Guardar para toda la plataforma
              </Button>
              <span className="muted small">Se aplica de inmediato, sin reiniciar.</span>
            </div>
          )}

          <h3 className="platform__title">Consumo por persona</h3>
          <div className="ai-usage__head">
            <Select value={days} onChange={setDays} options={[{ value: "7", label: "Últimos 7 días" }, { value: "30", label: "Últimos 30 días" }, { value: "90", label: "Últimos 90 días" }]} />
            {usage && (
              <span className="muted small">
                Total: {num(usage.totals.calls)} llamadas · {num(usage.totals.inputTokens + usage.totals.outputTokens)} tokens
              </span>
            )}
          </div>
          {usage === null ? (
            <Spinner size={16} />
          ) : usage.people.length === 0 ? (
            <p className="muted small">Nadie ha usado el asistente en este periodo.</p>
          ) : (
            <table className="ai-usage">
              <thead>
                <tr>
                  <th>Persona</th>
                  <th>Llamadas</th>
                  <th>Tokens de entrada</th>
                  <th>Tokens de salida</th>
                  <th>Detalle</th>
                </tr>
              </thead>
              <tbody>
                {usage.people.map((p) => (
                  <tr key={p.userId}>
                    <td>{p.name || "(sin nombre)"}</td>
                    <td>{num(p.calls)}</td>
                    <td>{num(p.inputTokens)}</td>
                    <td>{num(p.outputTokens)}</td>
                    <td className="small">
                      {p.byProvider.map((b) => (
                        <div key={`${b.provider}:${b.model}`}>
                          {AI_LABEL[b.provider as AiProvider] ?? b.provider} <span className="muted">· {b.model} · {num(b.inputTokens + b.outputTokens)} tokens</span>
                        </div>
                      ))}
                      <div className="muted">{p.byPurpose.map((u) => `${AI_PURPOSE_LABEL[u.purpose]}: ${num(u.tokens)}`).join(" · ")}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="muted small">Solo conteos de llamadas y tokens; nunca el contenido de las conversaciones.</p>

          <UsoAdmin open={open} />
        </div>
      </div>
    </Overlay>
  );
}
