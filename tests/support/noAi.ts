/**
 * Candado de las pruebas (núcleo y web): ninguna llama a un modelo de IA real, aunque el equipo tenga una llave puesta.
 * Quita las llaves del entorno y corta cualquier conexión a un proveedor antes de que salga, con un error que lo dice.
 */
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";

const AI_HOSTS =
  /(^|\.)(generativelanguage\.googleapis\.com|aiplatform\.googleapis\.com|[a-z0-9-]+-aiplatform\.googleapis\.com|openai\.com|openai\.azure\.com|anthropic\.com|deepseek\.com|mistral\.ai|groq\.com|openrouter\.ai|cohere\.(com|ai)|ai-gateway\.vercel\.sh)$/i;

export const isAiHost = (host: string) => AI_HOSTS.test(host);

for (const k of Object.keys(process.env)) if (/^(LINKY_AI_|GOOGLE_GENERATIVE_AI_|GEMINI_|GOOGLE_API_KEY|GOOGLE_VERTEX_|OPENAI_|ANTHROPIC_|DEEPSEEK_|MISTRAL_|AI_GATEWAY_)/.test(k)) delete process.env[k];

const refuse = (host: string) => new Error(`Una prueba intentó llamar a una IA real (${host}). Usa un modelo simulado.`);

// Toda conexión nueva (fetch, http, sockets) resuelve el nombre por aquí.
const lookup = dns.lookup;
dns.lookup = ((host: string, ...rest: unknown[]) => {
  const done = rest.at(-1) as (e: Error) => void;
  if (isAiHost(host)) return void process.nextTick(done, refuse(host));
  return (lookup as (...a: unknown[]) => void)(host, ...rest);
}) as typeof dns.lookup;
syncBuiltinESMExports();
