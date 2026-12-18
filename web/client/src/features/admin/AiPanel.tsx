/**
 * Inteligencia artificial (solo admin): conectar proveedores con su llave (se prueba al guardarla, va cifrada y no se
 * vuelve a mostrar), elegir qué usa cada tarea en toda la plataforma sin reiniciar, ver el saldo y el consumo por persona.
 * El servidor vuelve a validar el rol en cada ruta.
 */
import { useCallback, useEffect, useState } from "react";
import {
  AI_LABEL,
  AI_PROVIDERS,
  AI_PURPOSE_LABEL,
  aiConnectSchema,
  hasCap,
  type AiAdminView,
  type AiBalance,
  type AiCapability,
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
      <Icon name="check" size={14} /> Ahora: <strong>{AI_LABEL[route.provider] ?? route.provider}</strong>
      {route.model ? <span className="muted"> · {route.model}</span> : null}
    </p>
  ) : (
    <p className="ai-route ai-route--b">
      <Icon name="info" size={14} /> Plan B: {route.fallback}
    </p>
  );
}

/** Formulario para conectar un proveedor o cambiar su llave. */
function ConnectForm({ provider, onDone, onCancel }: { provider: AiProvider; onDone: (v: AiAdminView, message: string) => void; onCancel: () => void }) {
  const [key, setKey] = useState("");
  const [credentials, setCredentials] = useState("");
  const [location, setLocation] = useState("us-central1");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const vertex = provider === "vertex";

  const save = async () => {
    const v = aiConnectSchema.safeParse(vertex ? { credentials, location } : { key });
    if (!v.success) return setErrors(fieldErrors(v.error));
    setErrors({});
    setBusy(true);
    try {
      const r = await api.aiConnect(provider, v.data);
      setKey("");
      setCredentials("");
      onDone(r.view, r.message);
    } catch (e) {
      setErrors({ [vertex ? "credentials" : "key"]: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="ai-connect"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      noValidate
    >
      {vertex ? (
        <>
          <Field label="JSON de la cuenta de servicio" hint="Google Cloud › IAM › Cuentas de servicio › Claves. Se guarda cifrado." error={errors.credentials}>
            {(id) => <TextArea id={id} rows={4} value={credentials} spellCheck={false} onChange={(e) => setCredentials(e.target.value)} placeholder='{"type": "service_account", …}' />}
          </Field>
          <Field label="Región" error={errors.location}>
            {(id) => <Input id={id} value={location} onChange={(e) => setLocation(e.target.value)} />}
          </Field>
        </>
      ) : (
        <Field label={`Llave de ${AI_LABEL[provider]}`} hint="Se prueba con el proveedor al guardarla y se guarda cifrada. No se vuelve a mostrar." error={errors.key}>
          {(id) => <SecretInput id={id} value={key} onChange={setKey} placeholder="Pega la llave aquí" />}
        </Field>
      )}
      <div className="ai-connect__actions">
        <Button variant="primary" icon="shield" type="submit" loading={busy}>
          Guardar y probar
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
  const [editing, setEditing] = useState<AiProvider | null>(null);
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

  const connected = view.providers.map((p) => p.id);
  const able = (cap: AiCapability) => view.providers.filter((p) => hasCap(p.id, cap)).map((p) => ({ value: p.id as string, label: AI_LABEL[p.id] }));
  const dirty = JSON.stringify(draft) !== JSON.stringify(view.settings);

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
              <Icon name="info" size={14} /> Hoy responde <strong>{AI_LABEL[view.env.provider as AiProvider] ?? view.env.provider}</strong> ({view.env.model}), configurado en el servidor. Si conectas un proveedor aquí,
              pasa a mandar lo que elijas en este panel.
            </p>
          )}

          <h3 className="platform__title">Proveedores</h3>
          <ul className="ai-providers">
            {[...connected, ...AI_PROVIDERS.filter((x) => !connected.includes(x))].map((id) => {
              const p = view.providers.find((x) => x.id === id);
              return (
                <li key={id} className={`ai-provider ${p ? "is-on" : ""}`}>
                  <div className="ai-provider__head">
                    <div>
                      <strong>{AI_LABEL[id]}</strong>
                      {(view.settings.chat ?? connected[0]) === id && p && <span className="tag">Principal</span>}
                      <div className="ai-provider__caps">
                        {(["vision", "pdf", "embed", "dictation", "balance"] as const)
                          .filter((c) => hasCap(id, c))
                          .map((c) => (
                            <span key={c} className="tag tag--soft">
                              {CAP[c]}
                            </span>
                          ))}
                      </div>
                    </div>
                    {!p && editing !== id && (
                      <Button size="sm" icon="plus" onClick={() => setEditing(id)}>
                        Conectar
                      </Button>
                    )}
                  </div>
                  {p && (
                    <div className="ai-provider__body">
                      <p className="small">
                        Llave: <code>{p.keyHint}</code>
                        {p.location ? <span className="muted"> · {p.location}</span> : null}
                      </p>
                      {p.test && (
                        <p className={`small ${p.test.ok ? "platform__ok" : "platform__bad"}`}>
                          <Icon name={p.test.ok ? "check" : "alert"} size={13} /> {p.test.message} <span className="muted">· probada {when(p.test.at)}</span>
                        </p>
                      )}
                      <Field label="Modelo de conversación">
                        {(fid) => (
                          <Select id={fid} value={p.model} onChange={(model) => void run(`model:${id}`, () => api.aiConnect(id, { model }))} options={p.models.map((m) => ({ value: m, label: m }))} />
                        )}
                      </Field>
                      <div className="ai-provider__actions">
                        <Button size="sm" icon="refresh" loading={busy === `test:${id}`} onClick={() => void run(`test:${id}`, () => api.aiTest(id))}>
                          Probar de nuevo
                        </Button>
                        <Button size="sm" variant="ghost" icon="pencil" onClick={() => setEditing(editing === id ? null : id)}>
                          Cambiar llave
                        </Button>
                        {(view.settings.chat ?? connected[0]) !== id && (
                          <Button size="sm" variant="ghost" icon="check" aria-label={`Hacer principal a ${AI_LABEL[id]}`} loading={busy === `main:${id}`} onClick={() => void run(`main:${id}`, async () => ({ ...(await api.aiSettings({ ...view.settings, chat: id })), message: `${AI_LABEL[id]} es ahora el proveedor principal.` }))}>
                            Hacer principal
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="danger"
                          icon="trash"
                          onClick={async () => {
                            const ok = await confirm({ title: `Quitar ${AI_LABEL[id]}`, message: "Se borra su llave de Linky. Las tareas que lo usaban pasan al siguiente proveedor conectado o a su plan B.", confirmLabel: "Quitar", tone: "danger" });
                            if (ok) await run(`rm:${id}`, () => api.aiRemove(id));
                          }}
                        >
                          Quitar
                        </Button>
                      </div>
                    </div>
                  )}
                  {editing === id && (
                    <ConnectForm
                      provider={id}
                      onCancel={() => setEditing(null)}
                      onDone={(v, message) => {
                        apply(v);
                        setEditing(null);
                        toast("ok", message);
                        loadBalances();
                      }}
                    />
                  )}
                </li>
              );
            })}
          </ul>

          <h3 className="platform__title">Qué usa cada tarea</h3>
          {connected.length === 0 ? (
            <p className="muted small">Conecta al menos un proveedor para elegir qué usa cada tarea.</p>
          ) : (
            <div className="ai-tasks">
              <section className="platform__card">
                <h3>Conversación</h3>
                <Select value={(draft.chat ?? connected[0]) as string} onChange={(v) => setDraft({ ...draft, chat: v as AiProvider })} options={view.providers.map((p) => ({ value: p.id as string, label: `${AI_LABEL[p.id]} · ${p.model}` }))} />
                <Switch checked={draft.fallback} onChange={(fallback) => setDraft({ ...draft, fallback })} label="Si falla, seguir con otro proveedor conectado" />
                <RouteLine route={view.routes.chat} />
                {view.routes.backup.length > 0 && <p className="muted small">Respaldo: {view.routes.backup.map((b) => AI_LABEL[b]).join(", ")}</p>}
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

          <h3 className="platform__title">
            Saldo{" "}
            <IconButton icon="refresh" size="sm" label="Actualizar saldo" onClick={loadBalances} />
          </h3>
          {balances === null ? (
            <Spinner size={16} />
          ) : balances.length === 0 ? (
            <p className="muted small">Sin proveedores conectados.</p>
          ) : (
            <div className="platform__grid">
              {balances.map((b) => (
                <section key={b.provider} className="platform__card" aria-label={`Saldo de ${b.label}`}>
                  <h3>{b.label}</h3>
                  {b.balances.length ? (
                    b.balances.map((x) => (
                      <p key={x.currency} className={b.available ? "platform__ok" : "platform__bad"}>
                        {money(x.total, x.currency)}
                      </p>
                    ))
                  ) : (
                    <p className="muted small">{b.message}</p>
                  )}
                  {b.available === false && <p className="platform__bad small">Sin saldo disponible</p>}
                </section>
              ))}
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
