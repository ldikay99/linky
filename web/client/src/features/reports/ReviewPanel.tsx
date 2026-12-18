/**
 * «Revisión Azure» del equipo (líder y admin): lo que el área revisa en Azure, persona por persona, con el texto exacto de
 * cada mensaje para Google Chat. Solo lectura: no cambia nada en Azure y todavía no publica. El admin define aquí las
 * etiquetas de líder válidas, quién no se revisa y el proyecto del área.
 */
import { useCallback, useEffect, useState } from "react";
import type { SessionInfo } from "../../../../shared/protocol";
import { reviewSettingsSchema, type ReviewSettings, type TeamReviewView } from "../../../../shared/review";
import { isAdmin } from "../../../../shared/roles";
import { api } from "../../api";
import { EmptyState } from "../../ui/brand";
import { Icon } from "../../ui/icons";
import { copyText } from "../../ui/Markdown";
import { Button, Field, IconButton, Input, Overlay, Spinner, TextArea, useToast } from "../../ui/primitives";

const ddmm = (ymd: string) => `${ymd.slice(8, 10)}-${ymd.slice(5, 7)}`;
const lines = (s: string) =>
  s
    .split(/[\n,;]/)
    .map((x) => x.trim())
    .filter(Boolean);

/** Un mensaje como se publicaría, con su botón de copiar. */
export function ReviewMessage({ para, texto }: { para: string; texto: string }) {
  const toast = useToast();
  return (
    <article className="review-msg" aria-label={`Mensaje para ${para}`}>
      <header>
        <strong>{para}</strong>
        <IconButton icon="copy" size="sm" label="Copiar el mensaje" onClick={() => void copyText(texto).then((ok) => toast(ok ? "ok" : "error", ok ? "Mensaje copiado." : "No se pudo copiar."))} />
      </header>
      <pre>{texto}</pre>
    </article>
  );
}

function Settings({ onSaved }: { onSaved: () => void }) {
  const [data, setData] = useState<{ ajustes: ReviewSettings; etiquetas: string[] } | null>(null);
  const [tags, setTags] = useState("");
  const [exclude, setExclude] = useState("");
  const [project, setProject] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  useEffect(() => {
    api.reviewSettings().then(
      (d) => {
        setData(d);
        setTags(d.ajustes.etiquetasLider.join("\n"));
        setExclude(d.ajustes.excluir.join("\n"));
        setProject(d.ajustes.proyecto);
      },
      (e) => setError((e as Error).message),
    );
  }, []);
  const save = async () => {
    const parsed = reviewSettingsSchema.safeParse({ etiquetasLider: lines(tags), excluir: lines(exclude), proyecto: project });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Revisa los datos.");
    setSaving(true);
    try {
      setData(await api.saveReviewSettings(parsed.data));
      setError(null);
      toast("ok", "Ajustes guardados.");
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <details className="review-settings">
      <summary>Ajustes del área</summary>
      <div className="review-settings__body">
        <Field label="Etiquetas de líder válidas" hint={`Una por línea, como van en Azure. También cuentan las de los líderes con cuenta${data?.etiquetas.length ? `: hoy valen ${data.etiquetas.join(", ")}` : ""}.`} error={error}>
          {(id) => <TextArea id={id} rows={4} value={tags} onChange={(e) => setTags(e.target.value)} placeholder={"NOMBRE LÍDER\nOTRO LÍDER"} />}
        </Field>
        <Field label="No revisar a" hint="Correos o nombres, uno por línea (cuentas de servicio, personas que ya no están).">
          {(id) => <TextArea id={id} rows={3} value={exclude} onChange={(e) => setExclude(e.target.value)} />}
        </Field>
        <Field label="Proyecto del área" hint="Vacío: el que más Tasks con etiqueta de líder tiene.">
          {(id) => <Input id={id} value={project} onChange={(e) => setProject(e.target.value)} />}
        </Field>
        <div>
          <Button size="sm" variant="primary" loading={saving} onClick={() => void save()}>
            Guardar
          </Button>
        </div>
      </div>
    </details>
  );
}

function Review({ data }: { data: TeamReviewView }) {
  const r = data.resumen;
  const people = data.mensajes.filter((m) => m.tipo === "persona");
  const leaders = data.mensajes.filter((m) => m.tipo === "lider");
  const general = data.mensajes.find((m) => m.tipo === "general");
  const clean = data.personas.filter((p) => !p.mensaje).map((p) => p.persona.nombre);
  return (
    <>
      <p className="hours-sprint">
        <strong>Revisión Azure ({ddmm(data.hoy)})</strong>
        {data.sprintArea ? ` · ${data.sprintArea.proyecto} · ${data.sprintArea.nombre} (${ddmm(data.sprintArea.inicio)} al ${ddmm(data.sprintArea.fin)})` : ""}
      </p>
      <dl className="hours-totals">
        <div className={r.conPendientes ? "is-warn" : ""}>
          <dt>Con algo por corregir</dt>
          <dd>
            {r.conPendientes} de {r.personas}
          </dd>
        </div>
        <div>
          <dt>Sin Tasks en el sprint</dt>
          <dd>{r.sinTareas}</dd>
        </div>
        <div>
          <dt>Tasks revisadas</dt>
          <dd>{r.tareas}</dd>
        </div>
        <div>
          <dt>Listas para cerrar</dt>
          <dd>{r.listasParaCerrar}</dd>
        </div>
      </dl>
      <ul className="hours-notes" aria-label="Avisos de la revisión">
        <li className="hours-note">
          <Icon name="info" size={14} /> {data.publicacion}
          {data.cache ? ` Lectura de las ${new Date(data.cache).toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit" })}.` : ""}
        </li>
        {data.avisos.map((a) => (
          <li key={a} className="hours-note hours-note--warn">
            <Icon name="alert" size={14} /> {a}
          </li>
        ))}
      </ul>
      <section className="review-group" aria-label="Mensajes por persona">
        <h3>Personas ({people.length})</h3>
        {people.map((m, i) => (
          <ReviewMessage key={i} para={m.destinatario?.nombre ?? ""} texto={m.texto} />
        ))}
        {clean.length > 0 && <p className="muted small">Al día, sin mensaje: {clean.join(", ")}.</p>}
      </section>
      <section className="review-group" aria-label="Listas para cerrar">
        <h3>Listas para cerrar ({leaders.length})</h3>
        {leaders.length ? leaders.map((m, i) => <ReviewMessage key={i} para={m.destinatario?.etiqueta ?? ""} texto={m.texto} />) : <p className="muted small">Ninguna Task entregada cumple todavía todas las reglas.</p>}
      </section>
      {general && (
        <section className="review-group" aria-label="Mensaje general">
          <h3>General</h3>
          <ReviewMessage para="Todo el equipo" texto={general.texto} />
        </section>
      )}
    </>
  );
}

export function ReviewPanel({ open, onClose, session }: { open: boolean; onClose: () => void; session: SessionInfo }) {
  const [data, setData] = useState<TeamReviewView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async (force: boolean) => {
    setLoading(true);
    try {
      setData(await api.teamReview(force));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    if (open && !data && !loading) void load(false);
    // Solo al abrir: «Leer de nuevo» vuelve a Azure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return (
    <Overlay open={open} onClose={onClose} kind="viewer" label="Revisión Azure">
      <div className="sheet">
        <header className="sheet__head">
          <div>
            <h2>Revisión Azure</h2>
            <p className="sheet__sub">
              <Icon name="check" size={13} /> Las reglas del área sobre cada persona de tu equipo, con el texto de cada mensaje para Chat. Solo lectura.
            </p>
          </div>
          <div className="sheet__actions">
            <IconButton icon="refresh" label="Leer de nuevo" side="bottom" onClick={() => void load(true)} disabled={loading} />
            <IconButton icon="x" label="Cerrar" side="bottom" onClick={onClose} />
          </div>
        </header>
        {isAdmin(session.user) && (
          <div className="hours-bar">
            <Settings onSaved={() => void load(true)} />
          </div>
        )}
        <div className="sheet__body hours-body" aria-busy={loading}>
          {loading && !data ? (
            <div className="center pad">
              <Spinner size={20} />
              <span className="muted small">Revisando en Azure a cada persona del equipo. Puede tardar unos minutos.</span>
            </div>
          ) : error && !data ? (
            <EmptyState compact size={44} title="No se pudo armar la revisión" text={error} />
          ) : (
            data && <Review data={data} />
          )}
          {loading && data && (
            <p className="muted small hours-loading" role="status">
              <Spinner size={13} /> Actualizando…
            </p>
          )}
        </div>
      </div>
    </Overlay>
  );
}
