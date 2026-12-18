/** Azure mínimo para probar tokens: cada organización acepta los de su lista y puede dejar de responder. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { cleanup } from "./day.js";

export const ORG_A = "https://dev.azure.com/OrgUno";
export const ORG_B = "https://dev.azure.com/OrgDos";
const tok = (c: string) => c.repeat(52);
export const [A1, A2, B1, B2, MALO] = [tok("a"), tok("b"), tok("c"), tok("d"), tok("z")];

/** Azure mínimo: cada organización acepta los tokens de su lista y puede dejar de responder. */
export async function startAzure() {
  const accepts: Record<string, Set<string>> = { OrgUno: new Set([A1]), OrgDos: new Set([B1]) };
  const down = new Set<string>();
  const used: Record<string, string[]> = { OrgUno: [], OrgDos: [] };
  const server: Server = createServer((req, res) => {
    const org = new URL(req.url!, "http://x").pathname.split("/")[1];
    const pat = Buffer.from((req.headers.authorization ?? "").replace(/^Basic /, ""), "base64").toString().slice(1);
    const send = (status: number, body: unknown) => void res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (down.has(org)) return send(503, { message: "no disponible" });
    used[org]?.push(pat);
    if (!accepts[org]?.has(pat)) return send(401, { message: "TF400813: no autorizado" });
    const p = new URL(req.url!, "http://x").pathname;
    if (p.endsWith("/_apis/connectionData")) return send(200, { authenticatedUser: { id: "u1", providerDisplayName: "Persona Prueba", descriptor: "aad.persona", properties: { Account: { $value: "persona@ejemplo.com" } } } });
    if (p.endsWith("/_apis/projects")) return send(200, { value: [{ name: "Proyecto" }] });
    return send(200, { value: [] });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(() => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, accepts, down, used };
}
