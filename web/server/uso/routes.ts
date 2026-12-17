/** Uso responsable por HTTP: topes y registro (admin y owner) y lo propio de cada persona. Nunca sale el texto de nadie. */
import type { FastifyInstance } from "fastify";
import { CATEGORIAS, topesSchema, type Categoria, type UsoAdmin, type UsoPropio } from "../../shared/uso.js";
import type { Config } from "../config.js";
import { parse } from "../http.js";
import type { Store } from "../store/db.js";
import { ACCIONES, type Uso } from "./index.js";
import { saveTopes } from "./topes.js";

const ADMIN = { config: { role: "admin" as const } };

export function registerUsoRoutes(app: FastifyInstance, { store, config, uso }: { store: Store; config: Config; uso: Uso }) {
  const view = async (): Promise<UsoAdmin> => {
    const [topes, rows, people] = await Promise.all([uso.topes(), store.auditOf(ACCIONES, 300), store.listUsers()]);
    const names = new Map(people.map((u) => [u.id, u.name || u.email || ""]));
    const registro = rows.flatMap((r) => {
      const [categoria, ...donde] = (r.detail ?? "").split(" · ");
      return CATEGORIAS.includes(categoria as Categoria) ? [{ id: r.id, quien: r.userId ? (names.get(r.userId) ?? null) : null, categoria: categoria as Categoria, donde: donde.join(" · "), at: r.at }] : [];
    });
    return { topes, porDefecto: config.ai.topes, registro };
  };

  app.get("/api/admin/uso", ADMIN, view);
  app.put("/api/admin/uso/topes", ADMIN, async (req, reply) => {
    const body = parse(topesSchema, req.body, reply);
    if (!body) return;
    await saveTopes(store, body);
    await store.audit(req.user!.id, "admin.uso.topes", Object.entries(body).map(([k, v]) => `${k} ${v}`).join(", "));
    return view();
  });

  app.get("/api/me/uso", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req): Promise<UsoPropio> => uso.propio(req.user!.id));
}
