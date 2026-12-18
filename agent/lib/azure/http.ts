/**
 * Peticiones a Azure DevOps fuera del cliente de work items (`client.ts`).
 *
 * - `azureFetch`: una petición sin seguir redirecciones (las credenciales no salen hacia otro host), con tiempo
 *   máximo y sesión verificada (401, 3xx o la página de login → `AzureSessionExpiredError`).
 * - `azureReadJson`: lecturas (GET y consultas WIQL/batch, que no modifican nada) con reintentos acotados ante
 *   fallos pasajeros (red, 429, 5xx). Las ESCRITURAS no reintentan: ahí manda el journal fail-closed.
 * - `createAzureReader`: las lecturas comunes de una organización con sus cabeceras.
 */
import { validateOrganizationUrl } from "../security/orgUrl.js";
import { assertAzureAuthenticated, azureAuthHeaders, AzureSessionExpiredError, type AzureAuth } from "./client.js";

export type AzureCredentials = Pick<AzureAuth, "pat" | "cookie">;

const TIMEOUT_MS = 30_000;
const READ_ATTEMPTS = 3;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Error definitivo (4xx distinto de 429): reintentar no lo arregla. */
class AzureHttpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AzureHttpError";
  }
}

export function azureJsonHeaders(auth: AzureCredentials): Record<string, string> {
  return { ...azureAuthHeaders(auth), accept: "application/json" };
}

export async function azureFetch(
  doFetch: typeof fetch,
  url: string,
  init: { method?: string; headers: Record<string, string>; body?: unknown; timeoutMs?: number },
): Promise<Response> {
  const hasBody = init.body !== undefined;
  const res = await doFetch(url, {
    method: init.method ?? (hasBody ? "POST" : "GET"),
    headers: hasBody ? { ...init.headers, "content-type": "application/json" } : init.headers,
    body: hasBody ? JSON.stringify(init.body) : undefined,
    redirect: "manual",
    signal: AbortSignal.timeout(init.timeoutMs ?? TIMEOUT_MS),
  });
  assertAzureAuthenticated(res);
  return res;
}

export async function azureReadJson<T>(
  doFetch: typeof fetch,
  url: string,
  headers: Record<string, string>,
  body?: unknown,
  attempts = READ_ATTEMPTS,
  timeoutMs?: number,
): Promise<T> {
  const where = `Azure ${new URL(url).pathname}`;
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await azureFetch(doFetch, url, { headers, body, timeoutMs });
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      if (!res.ok) throw new AzureHttpError(`${where}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
      return (await res.json()) as T;
    } catch (e) {
      if (e instanceof AzureSessionExpiredError || e instanceof AzureHttpError) throw e;
      lastError = e;
      if (i < attempts - 1) await sleep(400 * 2 ** i);
    }
  }
  throw new Error(`${where}: ${String((lastError as Error)?.message ?? lastError)} (tras ${attempts} intentos)`);
}

export type WorkItemFields = { id: number; rev: number; fields: Record<string, unknown> };

/** Consultas simultáneas a una organización: con más, Azure empieza a rechazar. */
export const AZURE_PARALLEL = 8;

/** Aplica `fn` a todos con un máximo de consultas a la vez; el resultado conserva el orden. */
export async function mapLimited<T, R>(items: T[], fn: (x: T) => Promise<R>, parallel = AZURE_PARALLEL): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, items.length) }, worker));
  return out;
}

/**
 * Datos que no cambian durante un comando (usuario de la credencial, sprints y estados del proyecto): varias partes los
 * piden a la vez y se leen una sola vez. Por credencial, y solo con la red real.
 */
const steady = new Map<string, Promise<unknown>>();
const STEADY = /^\/_apis\/connectionData|\/classificationnodes\/|\/workitemtypes\/[^/]+\/states/;

/**
 * Lecturas de una organización. `path` empieza con "/" (relativo a la organización) o es una URL completa. `timeoutMs`: lo
 * que se espera cada respuesta (por defecto 30 s); quien no puede quedarse esperando a una organización caída lo baja.
 */
export function createAzureReader(input: { organizationUrl: string; auth: AzureCredentials; fetchImpl?: typeof fetch; timeoutMs?: number }) {
  const organizationUrl = validateOrganizationUrl(input.organizationUrl).organizationUrl;
  const doFetch = input.fetchImpl ?? fetch;
  const headers = azureJsonHeaders(input.auth);
  const url = (path: string) => (/^https:\/\//i.test(path) ? path : `${organizationUrl}${path}`);
  const read = <T>(path: string, attempts?: number) => azureReadJson<T>(doFetch, url(path), headers, undefined, attempts, input.timeoutMs);
  const get = <T>(path: string, attempts?: number): Promise<T> => {
    if (input.fetchImpl || !STEADY.test(path)) return read<T>(path, attempts);
    const key = `${JSON.stringify(headers)} ${url(path)}`;
    const known = steady.get(key) as Promise<T> | undefined;
    if (known) return known;
    const p = read<T>(path, attempts);
    steady.set(key, p);
    p.catch(() => steady.delete(key)); // un error no se queda guardado
    return p;
  };
  const post = <T>(path: string, body: unknown) => azureReadJson<T>(doFetch, url(path), headers, body, undefined, input.timeoutMs);
  return {
    organizationUrl,
    get,
    post,
    /** Usuario de la credencial. */
    connectionData: (attempts?: number) =>
      get<{ authenticatedUser: { id: string; providerDisplayName?: string; descriptor?: string; properties?: { Account?: { $value?: string } } } }>(
        "/_apis/connectionData",
        attempts,
      ),
    /** IDs de una consulta WIQL (hasta `top`). */
    async wiqlIds(query: string, top = 200): Promise<number[]> {
      const r = await post<{ workItems: Array<{ id: number }> }>(`/_apis/wit/wiql?api-version=7.1&$top=${top}`, { query });
      return r.workItems.map((w) => w.id);
    },
    /** Campos de hasta 200 work items en una sola consulta; con `asOf` (ISO), como estaban en ese momento. */
    async workItemsBatch(ids: number[], fields: string[], asOf?: string): Promise<WorkItemFields[]> {
      if (!ids.length) return [];
      const r = await post<{ value: WorkItemFields[] }>("/_apis/wit/workitemsbatch?api-version=7.1", { ids: ids.slice(0, 200), fields, ...(asOf ? { asOf } : {}) });
      return r.value;
    },
    /** Estado → categoría (Proposed, InProgress, Resolved, Completed, Removed) de un tipo en un proyecto. */
    async stateCategories(project: string, type: string): Promise<Map<string, string>> {
      const r = await get<{ value: Array<{ name: string; category: string }> }>(
        `/${encodeURIComponent(project)}/_apis/wit/workitemtypes/${encodeURIComponent(type)}/states?api-version=7.1`,
      );
      return new Map(r.value.map((s) => [s.name, s.category]));
    },
    editUrl: (project: string, id: number) => `${organizationUrl}/${encodeURIComponent(project)}/_workitems/edit/${id}`,
  };
}

export type AzureReader = ReturnType<typeof createAzureReader>;
