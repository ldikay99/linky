/**
 * Se precarga (NODE_OPTIONS=--import) en el CLI de Linky que lanza la web durante las pruebas de punta a punta.
 * - Las peticiones a Azure DevOps y a Ripor van a los servidores HTTP simulados de la prueba (LINKY_TEST_NET_MAP:
 *   {"https://dev.azure.com": "http://127.0.0.1:<puerto>", ...}); la ruta y el cuerpo no cambian.
 * - Cualquier otro destino fuera de este equipo (Google, Azure real de otra organización…) se bloquea y queda anotado
 *   en LINKY_TEST_NET_LOG, para que la prueba falle si algo intentó salir.
 * - El navegador (playwright-core: Calendar, Gmail, inicios de sesión) no se puede cargar: nunca se abre una ventana ni
 *   se visita Google.
 */
import { appendFileSync } from "node:fs";
import { registerHooks } from "node:module";

// Se leen en cada petición: un proceso caliente recibe las variables con cada llamada, no al arrancar.
const map = () => JSON.parse(process.env.LINKY_TEST_NET_MAP || "{}");
const LOCAL = new Set(["127.0.0.1", "localhost", "[::1]"]);

function note(kind, target) {
  const log = process.env.LINKY_TEST_NET_LOG;
  if (log) appendFileSync(log, `${JSON.stringify({ kind, target })}\n`);
}

const realFetch = globalThis.fetch;
globalThis.fetch = async function guardedFetch(input, init) {
  const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const url = new URL(href);
  const base = map()[url.origin];
  if (base) {
    const next = `${base}${url.pathname}${url.search}`;
    return realFetch(input instanceof Request ? new Request(next, input) : next, init);
  }
  if (LOCAL.has(url.hostname)) return realFetch(input, init);
  note("fetch", url.origin);
  throw new TypeError(`fetch failed: red bloqueada en las pruebas (${url.origin})`);
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/^playwright(-core)?(\/|$)/.test(specifier)) {
      note("browser", specifier);
      const e = new Error(`Navegador bloqueado en las pruebas: ${specifier}`);
      e.code = "ERR_MODULE_NOT_FOUND";
      throw e;
    }
    return nextResolve(specifier, context);
  },
});
