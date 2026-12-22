/**
 * «Revisión Azure» del equipo (solo lectura): la arma el núcleo (`report team-review`) con la credencial y el rol de
 * quien la pide. Un líder ve su equipo (lo que lleva su etiqueta); admin y owner, el área. Las etiquetas de
 * líder válidas son las que el admin anota aquí más las de los líderes con cuenta, y llegan también a cada persona en
 * LINKY_ACCESS (regla E7 de su informe de reglas).
 *
 * Publicar los mensajes en Google Chat lo hace el `TeamReviewPublisher` de quien la pide (work/googleChat.ts): en el espacio de
 * su equipo, cada persona en su hilo. Sin espacio conectado, la revisión queda como vista previa.
 */
import { nameTags } from "../../agent/lib/azure/explore.js";
import { tagForNames } from "../../agent/lib/azure/scope.js";
import type { FastifyInstance } from "fastify";
import type { TeamReviewMessage, TeamReviewPublisher } from "../../agent/lib/azure/teamReview.js";
import { reviewQuerySchema, reviewSettingsSchema, type ReviewSettings, type TeamReviewView } from "../shared/review.js";
import { roleCan } from "../shared/roles.js";
import { expected } from "./errors.js";
import { parse } from "./http.js";
import { cliError } from "./linky/cliError.js";
import { cli, type Workspace } from "./linky/workspace.js";
import type { Store, UserRow } from "./store/db.js";

const SETTING = "revision.area";
const ADMIN = { config: { role: "admin" as const, rateLimit: { max: 30, timeWindow: "1 minute" } } };
/** Cada revisión lee a todo el equipo en Azure: pocas por minuto. */
const LEAD = { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } };

export type ReviewStore = Pick<Store, "listUsers" | "platformSetting" | "setPlatformSetting" | "audit">;

/** Ajustes guardados; uno ilegible vale como vacío. */
export async function reviewSettings(store: Pick<Store, "platformSetting">): Promise<ReviewSettings> {
  const raw = await store.platformSetting(SETTING).catch(() => null);
  const parsed = raw ? reviewSettingsSchema.safeParse((() => { try { return JSON.parse(raw) as unknown; } catch { return null; } })()) : null;
  return parsed?.success ? parsed.data : reviewSettingsSchema.parse({});
}

/** Etiquetas de líder válidas: las que anotó el admin más la que forma el nombre de cada líder con cuenta, si es una sola. */
export async function areaLeaderTags(store: Pick<Store, "platformSetting" | "listUsers">): Promise<string[]> {
  const [s, users] = await Promise.all([reviewSettings(store), store.listUsers()]);
  const own = users.filter((u) => !u.disabledAt && u.role === "lider" && !tagForNames(s.etiquetasLider, [u.name, u.email])).map((u) => nameTags(u.name)).filter((t) => t.length === 1);
  const all = [...s.etiquetasLider, ...own.flat()];
  return all.filter((t, i) => all.findIndex((x) => x.trim().toLowerCase() === t.trim().toLowerCase()) === i);
}

export type TeamReviewService = ReturnType<typeof createTeamReview>;

export function createTeamReview(deps: { store: ReviewStore; workspaceFor: (u: UserRow) => Workspace; publisher?: (u: UserRow) => TeamReviewPublisher | null }) {
  const { store } = deps;

  async function run(user: UserRow, opts: { force?: boolean } = {}): Promise<TeamReviewView> {
    if (!roleCan(user.role).teamView) throw expected("La revisión del equipo es para líder y admin.", 403);
    const [s, area] = await Promise.all([reviewSettings(store), areaLeaderTags(store)]);
    // Un líder que no está en la lista del área: la que forma su nombre (basta su token).
    const own = tagForNames(area, [user.name, user.email]) ? [] : nameTags(user.name ?? undefined);
    const tags = [...area, ...own];
    // Su revisión es la de su etiqueta: la del área que lo nombra o la de su nombre.
    const mine = user.role === "lider" ? (tagForNames(area, [user.name, user.email]) ?? own[0]) : undefined;
    if (!tags.length) throw expected("Falta la lista de etiquetas de líder del área: el administrador la anota en Revisión Azure.", 409);
    const args = [
      "report",
      "team-review",
      `--leader-tags=${tags.join(",")}`,
      ...(s.excluir.length ? [`--exclude=${s.excluir.join(",")}`] : []),
      ...(s.proyecto ? [`--project=${s.proyecto}`] : []),
      ...(opts.force ? ["--fresh"] : []),
      ...(mine ? [`--tag=${mine}`] : []),
    ];
    const r = await cli(deps.workspaceFor(user), args, { timeoutMs: 290_000 });
    const view = r.json as TeamReviewView | null;
    if (!r.ok || !view?.mensajes) throw expected(cliError(r.text), 422);
    return view;
  }

  /** Publica los mensajes en el espacio de quien la pide (`day`: el de la revisión, para los hilos). Sin publicador, no sale nada. */
  async function publish(user: UserRow, messages: TeamReviewMessage[], day: string): Promise<{ publicados: boolean; detalle: string[] }> {
    const publisher = deps.publisher?.(user);
    if (!publisher) return { publicados: false, detalle: ["Vista previa: la publicación en Chat aún no está conectada."] };
    const r = await publisher.publish(messages, { hilo: day });
    return { publicados: r.every((x) => x.ok), detalle: r.map((x) => x.detalle) };
  }

  function register(app: FastifyInstance) {
    app.get("/api/team/review", LEAD, async (req, reply) => {
      const q = parse(reviewQuerySchema, req.query, reply);
      if (!q) return;
      const view = await run(req.user!, { force: q.force === "1" });
      await store.audit(req.user!.id, "team.review.view", `${view.resumen.personas} personas, ${view.mensajes.length} mensajes`);
      return view;
    });
    app.get("/api/admin/review/settings", ADMIN, async () => ({ ajustes: await reviewSettings(store), etiquetas: await areaLeaderTags(store) }));
    app.put("/api/admin/review/settings", ADMIN, async (req, reply) => {
      const body = parse(reviewSettingsSchema, req.body, reply);
      if (!body) return;
      await store.setPlatformSetting(SETTING, JSON.stringify(body));
      await store.audit(req.user!.id, "admin.review.settings", `${body.etiquetasLider.length} etiquetas, ${body.excluir.length} excluidos`);
      return { ajustes: body, etiquetas: await areaLeaderTags(store) };
    });
  }

  return { run, publish, register, settings: () => reviewSettings(store) };
}
