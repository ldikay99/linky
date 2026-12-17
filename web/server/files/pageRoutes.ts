/**
 * Un HTML de la persona visto como página. Es código ajeno: se muestra aislado de Linky por cuatro capas, y cualquiera sola ya impide que
 * llegue a la sesión.
 *
 * 1. Sus guiones no corren. La política solo admite, por su huella, los dos guiones fijos de Linky que pasan láminas. No hay un botón
 *    para activarlos: con ellos corriendo, los navegadores dejan salir datos por WebRTC y al intentar navegar (la consulta del nombre),
 *    aunque la política lo prohíba. Para usar sus funciones se descarga y se abre en el navegador, fuera de Linky.
 * 2. Marco con `sandbox` y sin `allow-same-origin`, dicho también en la cabecera: aunque alguien abra la dirección directamente, la página
 *    no tiene el origen de Linky, ni cookies, ni almacenamiento, ni ventanas, ni formularios, ni descargas.
 * 3. Nada de la red: ni imágenes, ni estilos, ni letras, ni conexiones; solo lo que viene dentro del archivo.
 * 4. El marco va dentro de otro de Linky con su propia política. La de Linky admite un marco de Google (el puente); sin este paso, un
 *    archivo podría navegar hacia ahí.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { MSG } from "../../shared/messages.js";
import { Schemas } from "../../shared/schemas.js";
import { DECK_JS, hashOf } from "../documents/web/script.js";
import { bad, parse } from "../http.js";
import type { UserRow } from "../store/db.js";
import type { Files } from "./files.js";
import { PLAYER_JS } from "./html/player.js";

const NOTHING = "default-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'self'";
/** La política de la página ajena. `slides`: hay láminas que pasar. */
export const pagePolicy = (slides: boolean) =>
  `${NOTHING}; img-src data:; media-src data:; font-src data:; style-src 'unsafe-inline' data:; script-src ${slides ? `${hashOf(PLAYER_JS)} ${hashOf(DECK_JS)}` : "'none'"}; connect-src 'none'; frame-src 'none'; worker-src 'none'; manifest-src 'none'; sandbox${slides ? " allow-scripts" : ""}`;
/** La del marco de Linky que la contiene: solo puede mostrar algo de este mismo servidor. */
export const framePolicy = `${NOTHING}; style-src 'unsafe-inline'; frame-src 'self'`;

export function registerPageRoutes(app: FastifyInstance, deps: { files: Files; user: (req: FastifyRequest) => UserRow }) {
  const { files, user } = deps;
  type Req = FastifyRequest<{ Params: { id: string } }>;
  const load = async (req: Req, reply: FastifyReply) => {
    const id = parse(Schemas.id, req.params.id, reply);
    if (!id) return null;
    const p = await files.page(user(req).id, id);
    if (!p) void bad(reply, MSG.fileNotFound, 404);
    return p && { id, ...p };
  };
  const page = (reply: FastifyReply, policy: string, html: string) =>
    reply.header("Content-Type", "text/html; charset=utf-8").header("Content-Security-Policy", policy).header("Cache-Control", "private, no-store").header("X-Content-Type-Options", "nosniff").header("Referrer-Policy", "no-referrer").send(html);

  app.get<{ Params: { id: string } }>("/api/files/:id/page", async (req, reply) => {
    const p = await load(req, reply);
    return p ? p.info : reply;
  });
  app.get<{ Params: { id: string } }>("/api/files/:id/page/marco", async (req, reply) => {
    const p = await load(req, reply);
    if (!p) return reply;
    const slides = Boolean(p.info.deck);
    return page(reply, framePolicy, `<!doctype html><html lang="es"><meta charset="utf-8"><title>Archivo aislado</title><style>html,body{margin:0;height:100%;overflow:hidden}iframe{border:0;width:100%;height:100%;display:block;background:#fff}</style><iframe title="Contenido del archivo" sandbox="${slides ? "allow-scripts" : ""}" referrerpolicy="no-referrer" src="/api/files/${p.id}/page/vista"></iframe></html>`);
  });
  app.get<{ Params: { id: string } }>("/api/files/:id/page/vista", async (req, reply) => {
    const p = await load(req, reply);
    return p ? page(reply, pagePolicy(Boolean(p.info.deck)), p.html) : reply;
  });
}
