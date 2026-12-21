/**
 * Configuración inicial conversada: una pregunta a la vez, en el orden en que cada respuesta ahorra la siguiente. Lo
 * respondido queda guardado en el servidor, así que se retoma donde iba, también desde otro equipo.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { ConnectorId, OnboardingDeduction, OnboardingDraft, OnboardingStepId, SessionInfo } from "../../../../shared/protocol";
import { api } from "../../api";
import { Isotype } from "../../ui/brand";
import { Icon } from "../../ui/icons";
import { Button } from "../../ui/primitives";
import { AzureConnect, LoginAction, type useConnectors } from "../connectors/Connectors";
import { Ask, DevStep, Failed, Looking, MeetingsStep, ProjectStep, RiporStep, ScheduleStep, TagStep, WorkStep, scheduleText } from "./steps";
import { Welcome } from "./Welcome";

type Skip = NonNullable<OnboardingDraft["skipped"]>[number];
type Step = { id: OnboardingStepId; done: boolean; summary: string; later?: boolean };

const TITLE: Record<OnboardingStepId, string> = {
  azure: "Azure DevOps",
  project: "Proyecto",
  tag: "Etiqueta del líder",
  work: "Tu trabajo",
  who: "HU y cierres",
  schedule: "Horario",
  google: "Google",
  ripor: "Ripor",
  meetings: "Reuniones",
  chat: "Google Chat",
  dev: "Repositorios",
};
/** Preguntas que se responden con lo que dice Azure. */
const FROM_AZURE: OnboardingStepId[] = ["project", "tag", "work", "who", "schedule"];

export function Onboarding({ session, connectors, onClose, onFinish, startAt }: { session: SessionInfo; connectors: ReturnType<typeof useConnectors>; onClose: () => void; onFinish: () => void; startAt?: OnboardingStepId }) {
  const [welcome, setWelcome] = useState(!session.onboarded && !startAt);
  const [draft, setDraft] = useState<OnboardingDraft | null>(null);
  const [deduced, setDeduced] = useState<OnboardingDeduction | null>(null);
  const [deduceError, setDeduceError] = useState<string | null>(null);
  const [editing, setEditing] = useState<OnboardingStepId | null>(startAt ?? null);
  const [saving, setSaving] = useState(false);
  const [profileSaved, setProfileSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const { items, busy, refresh } = connectors;
  const owner = session.user.role === "owner";
  const hasOrg = items.azure?.hasOrg === true;
  const org = items.azure?.orgs?.find((o) => o.primary)?.organizationUrl;

  useEffect(() => {
    api.onboardingDraft().then(setDraft, () => setDraft({}));
  }, []);
  const deduce = useCallback(() => {
    setDeduceError(null);
    setDeduced(null);
    api.onboardingDeduced().then(setDeduced, (e) => setDeduceError((e as Error).message));
  }, []);
  useEffect(() => {
    if (hasOrg) deduce();
  }, [hasOrg, org, deduce]);

  const saved = deduced?.profile;
  /** Lo respondido ahora y, si no, lo que ya estaba guardado. */
  const a = useMemo(
    () => ({
      project: draft?.project ?? saved?.project,
      tag: draft?.tag ?? saved?.tag,
      occupation: draft?.occupation ?? saved?.occupation,
      context: draft?.context ?? saved?.context,
      leads: draft?.leads ?? saved?.leads,
      schedule: draft?.schedule ?? saved?.schedule,
    }),
    [draft, saved],
  );
  const skipped = draft?.skipped ?? [];
  /** Dejó el perfil para después: con solo el token Linky ya lee su Azure; registrar el día lo pide cuando haga falta. */
  const later = skipped.includes("profile");

  const keep = (next: OnboardingDraft) => {
    setDraft(next);
    // Si el borrador no se pudo guardar, la persona sigue: solo perdería retomarlo más tarde.
    void api.saveOnboardingDraft(next).catch(() => undefined);
  };

  /** Guarda el perfil cuando ya está completo. Devuelve si se puede seguir. */
  const saveProfile = async (patch: OnboardingDraft): Promise<boolean> => {
    const all = { ...a, ...patch };
    if (!deduced || !all.project || all.tag === undefined || !all.occupation || !all.context || !all.schedule || (owner && all.leads === undefined)) return true;
    setSaving(true);
    setSaveError(null);
    try {
      await api.saveProfile({
        organizationUrl: deduced.organizationUrl,
        project: all.project,
        occupation: all.occupation,
        projectContext: all.context,
        assignedDisplayName: deduced.name || session.user.name,
        responsibleTag: all.tag,
        ...all.schedule,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        // Con cuenta propia en el servidor esto lo decide el rol que asignó el admin.
        huCreation: all.leads ? "user_or_ai_with_approval" : "leader_or_third_party_only",
        taskClose: all.leads ? "same_user" : "leader_or_third_party",
        huClose: all.leads ? "same_user" : "leader_or_third_party",
      });
      setProfileSaved(true);
      void refresh(["azure"], false);
      return true;
    } catch (e) {
      setSaveError((e as Error).message);
      return false;
    } finally {
      setSaving(false);
    }
  };
  const answer = async (patch: OnboardingDraft) => {
    // La respuesta se conserva aunque el perfil no se haya podido guardar: se reintenta sin volver a escribirla.
    keep({ ...draft, ...patch });
    if (await saveProfile(patch)) setEditing(null);
  };
  const skip = (id: Skip) => {
    keep({ ...draft, skipped: [...new Set([...skipped, id])] });
    setEditing(null);
  };

  const ok = (id: ConnectorId) => items[id]?.state === "connected";
  /** Una pregunta del perfil: respondida, o para después si dejó el perfil para luego. */
  const part = (id: OnboardingStepId, answered: boolean, summary: string): Step => (answered || !later ? { id, done: answered, summary } : { id, done: true, summary: "Para después", later: true });
  const stored = profileSaved || items.azure?.profileDone === true;
  const steps: Step[] = [
    { id: "azure", done: hasOrg, summary: [items.azure?.account, items.azure?.orgs?.map((o) => o.name).join(", ")].filter(Boolean).join(" · ") },
    part("project", !!a.project, a.project ?? ""),
    part("tag", a.tag !== undefined, a.tag || "Sin etiqueta"),
    part("work", !!a.occupation && !!a.context, a.occupation ?? ""),
    ...(owner ? [part("who", a.leads !== undefined, a.leads ? "Las creo y cierro yo" : "Las crea y cierra mi líder")] : []),
    // La última del perfil: está hecha cuando el perfil quedó guardado, no solo respondida.
    part("schedule", !!a.schedule && !saveError && stored, a.schedule ? scheduleText(a.schedule) : ""),
    { id: "google", done: ok("google") || skipped.includes("google"), summary: ok("google") ? (items.google?.account ?? "Conectado") : "Para después", later: !ok("google") },
    { id: "ripor", done: ok("ripor") || skipped.includes("ripor"), summary: ok("ripor") ? (items.ripor?.account ?? "Conectado") : "Para después", later: !ok("ripor") },
    ...(ok("google") ? [{ id: "meetings" as const, done: skipped.includes("meetings"), summary: "Clasificadas" }] : []),
    // Google Chat necesita la ventana de inicio de sesión: en el servidor del área no se ofrece.
    ...(session.interactiveLogin ? [{ id: "chat" as const, done: ok("chat") || skipped.includes("chat"), summary: ok("chat") ? (items.chat?.account ?? "Conectado") : "No lo uso" }] : []),
    { id: "dev", done: skipped.includes("dev"), summary: ok("dev") || ok("github") ? [ok("dev") ? (items.dev?.details[0]?.replace(/^Conectado: |\.$/g, "") ?? "Azure Repos") : "", ok("github") ? `GitHub: ${items.github?.account ?? "conectado"}` : ""].filter(Boolean).join(" · ") : "No programo" },
  ];
  const current = saving ? (editing ?? "schedule") : (editing ?? steps.find((s) => !s.done)?.id ?? null);
  const past = current ? steps.slice(0, steps.findIndex((s) => s.id === current)) : steps;
  const finished = steps.filter((s) => s.done).length;

  if (welcome) return <Welcome name={session.user.name} onStart={() => setWelcome(false)} onSkip={onFinish} />;

  const question = (): ReactNode => {
    // Azure decide todo lo demás: hasta saber si está conectado no se pregunta nada.
    if (!draft || !items.azure) return <Looking text="Un momento, miro en qué íbamos…" />;
    if (current === "azure") {
      return (
        <Ask
          title={hasOrg ? "¿Quieres conectar otra organización?" : "Empecemos por tu Azure DevOps"}
          controls={
            hasOrg && (
              <Button variant="primary" onClick={() => setEditing(null)}>
                Seguir así
              </Button>
            )
          }
        >
          <p>{hasOrg ? "Cada organización usa su propio token." : "Con tu token veo en qué trabajas y casi no tengo que preguntarte nada."}</p>
          <AzureConnect onDone={() => void refresh(["azure"], false).then(() => setEditing(null))} />
        </Ask>
      );
    }
    if (current && FROM_AZURE.includes(current)) {
      if (deduceError) {
        return (
          <Ask
            title="No pude leer tu Azure"
            controls={
              <>
                <Button variant="primary" icon="refresh" onClick={deduce}>
                  Intentar de nuevo
                </Button>
                <Button variant="ghost" onClick={() => setEditing("azure")}>
                  Revisar la conexión
                </Button>
                <Button variant="ghost" onClick={() => skip("profile")}>
                  Seguir sin esto
                </Button>
              </>
            }
          >
            <Failed text={deduceError} />
          </Ask>
        );
      }
      if (!deduced) return <Looking text="Estoy mirando en qué trabajas…" />;
      if (saving) return <Looking text="Guardo tu perfil…" />;
      if (saveError) {
        return (
          <Ask
            title="No pude guardar tu perfil"
            controls={
              <>
                <Button variant="primary" icon="refresh" onClick={() => void saveProfile({}).then((good) => good && setEditing(null))}>
                  Intentar de nuevo
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setSaveError(null);
                    setEditing("project");
                  }}
                >
                  Revisar mis respuestas
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setSaveError(null);
                    skip("profile");
                  }}
                >
                  Seguir sin guardarlo
                </Button>
              </>
            }
          >
            <Failed text={saveError} />
            <p>Tus respuestas quedan guardadas. Con tu token ya leo tu Azure; el perfil lo necesito para registrar tu día.</p>
          </Ask>
        );
      }
      if (current === "project") return <ProjectStep d={deduced} value={a.project} onAnswer={(project) => void answer({ project })} />;
      if (current === "tag") return <TagStep d={deduced} value={a.tag} onAnswer={(tag) => void answer({ tag })} />;
      if (current === "work") return <WorkStep occupation={a.occupation} context={a.context} deduced={deduced.context} onAnswer={(v) => void answer(v)} />;
      if (current === "schedule") return <ScheduleStep value={a.schedule} onAnswer={(schedule) => void answer({ schedule })} />;
      return (
        <Ask
          title="¿Quién crea tus HU y cierra tus Tasks?"
          controls={
            <>
              <Button variant={a.leads === false ? "secondary" : "primary"} onClick={() => void answer({ leads: true })}>
                Yo
              </Button>
              <Button variant={a.leads === false ? "primary" : "secondary"} onClick={() => void answer({ leads: false })}>
                Mi líder
              </Button>
            </>
          }
        >
          <p>Si lo hace tu líder, yo no creo HU ni cierro nada por ti.</p>
        </Ask>
      );
    }
    if (current === "google") {
      return (
        <Ask
          title="Conecta tu Google"
          controls={
            <Button variant="ghost" onClick={() => skip("google")}>
              Ahora no
            </Button>
          }
        >
          {items.google?.error && <Failed text={items.google.error} />}
          <p>{session.interactiveLogin ? "Tus reuniones y correos sirven de evidencia, y con la misma cuenta entro a Ripor." : session.googleSignIn || session.googleBridge ? "Tus reuniones y correos sirven de evidencia de tu día." : "Así tus reuniones sirven de evidencia de tu día."}</p>
          <LoginAction which="google" label="Iniciar sesión con Google" onDone={() => void refresh(["google", "ripor"], false).then(() => setEditing(null))} />
        </Ask>
      );
    }
    if (current === "ripor") {
      if (!items.ripor) return <Looking text="Estoy revisando tu Ripor…" />;
      return <RiporStep c={items.ripor} onChanged={() => void refresh(["ripor"], false).then(() => setEditing(null))} onLater={() => skip("ripor")} />;
    }
    if (current === "meetings") return <MeetingsStep onDone={() => skip("meetings")} />;
    if (current === "chat") {
      return (
        <Ask
          title="¿Tu equipo avisa la entrada y la salida en Google Chat?"
          controls={
            <Button variant="ghost" onClick={() => skip("chat")}>
              No
            </Button>
          }
        >
          <p>Si es así, elige el chat y te preparo los mensajes. Cada uno te lo muestro antes de enviarlo.</p>
          <LoginAction which="chat" label="Sí, elegir el chat" onDone={() => void refresh(["chat"], false).then(() => setEditing(null))} />
        </Ask>
      );
    }
    if (current === "dev") return <DevStep connected={ok("dev") || ok("github")} github={items.github} onChanged={() => void refresh(["dev", "github"], false)} onDone={() => skip("dev")} />;
    const names = steps.filter((s) => s.later && !FROM_AZURE.includes(s.id)).map((s) => TITLE[s.id]);
    const pending = later && !stored ? ["Tu perfil", ...names] : names;
    return (
      <Ask
        title={pending.length ? "Listo por ahora" : "Listo, ya puedo registrar tu día"}
        controls={
          <Button variant="primary" size="lg" icon="chat" onClick={onFinish}>
            Ir al chat
          </Button>
        }
      >
        <p>{pending.length ? `Te quedó para después: ${pending.length > 1 ? `${pending.slice(0, -1).join(", ")} y ${pending.at(-1)}` : pending[0]}. ${later && !stored ? "Tu perfil lo completas aquí cuando quieras (Configuración inicial en la barra lateral); lo demás, desde Conectores." : "Lo conectas cuando quieras desde Conectores."}` : "Pídeme «registra mi día» y te muestro todo antes de escribir."}</p>
      </Ask>
    );
  };

  return (
    <div className="onb">
      <header className="onb__top">
        <span className="onb__brand">
          <Isotype size={26} /> Configuración inicial
        </span>
        <Button variant="ghost" size="sm" onClick={onClose}>
          Terminar después
        </Button>
      </header>
      <div className="onb__progress" role="progressbar" aria-label="Avance" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={finished}>
        <span style={{ transform: `scaleX(${finished / steps.length})` }} />
      </div>
      <main className="onb__main">
        <div className="onb__thread">
          {!!draft && !!items.azure && past.length > 0 && (
            <ol className="onb__done">
              {past.map((s) => (
                <li key={s.id} className={s.later ? "is-later" : ""}>
                  <Icon name={s.later ? "clock" : "check"} size={15} />
                  <span className="onb__q">{TITLE[s.id]}</span>
                  <span className="onb__a">{s.summary}</span>
                  <Button size="sm" variant="ghost" disabled={saving} onClick={() => setEditing(s.id)}>
                    {s.id === "azure" ? "Agregar" : s.later ? (FROM_AZURE.includes(s.id) ? "Responder" : "Conectar") : "Cambiar"}
                  </Button>
                </li>
              ))}
            </ol>
          )}
          <div key={current ?? "fin"} aria-live="polite" aria-busy={busy.size > 0}>
            {question()}
          </div>
        </div>
      </main>
    </div>
  );
}
