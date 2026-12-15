/**
 * Papelera de Azure: preview con huella → la persona confirma → envío a la papelera (recuperable).
 * La huella cubre organización, id y revisión: si el work item cambió o es otro, no se borra nada.
 */
import { LinkyError } from "../cli/output.js";
import { jsonHash } from "../security/hash.js";
import { azureFetch, azureJsonHeaders, createAzureReader, type AzureCredentials } from "./http.js";
import { assertInScope, writeScope } from "./scope.js";

export type RecycleTarget = { id: number; type: unknown; title: unknown; state: unknown; project: unknown; rev: number };
export type RecyclePreview = { preview: RecycleTarget; snapshotHash: string; mostrarAlUsuario: string[] };
type Access = { organizationUrl: string; auth: AzureCredentials; fetchImpl?: typeof fetch };

const itemPath = (id: number) => `/_apis/wit/workitems/${id}?api-version=7.1`;
const again = (id: number) => `npm run linky -- azure delete --id ${id}`;

export function assertWorkItemId(raw: unknown): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new LinkyError("azure delete --id <workItemId> [--org …] [--approve --snapshot <hash>]");
  return id;
}

/**
 * Lo que se enviaría a la papelera y su huella (no escribe nada). Con rol de área, solo lo que está en su alcance
 * (lo suyo; un líder, también lo de su equipo; admin, lo de todos): se revisa aquí y otra vez al borrar.
 */
export async function previewRecycle(access: Access, id: number): Promise<RecyclePreview> {
  const reader = createAzureReader(access);
  const item = await reader.get<{ rev: number; fields: Record<string, unknown> }>(itemPath(id), 1);
  const f = item.fields;
  const scope = writeScope();
  if (scope) {
    const u = (await reader.connectionData(1)).authenticatedUser;
    assertInScope(scope, { id: u?.id || undefined, uniqueName: u?.properties?.Account?.$value || undefined, displayName: u?.providerDisplayName || undefined }, id, f);
  }
  const preview: RecycleTarget = { id, type: f["System.WorkItemType"], title: f["System.Title"], state: f["System.State"], project: f["System.TeamProject"], rev: item.rev };
  return {
    preview,
    snapshotHash: jsonHash({ organizationUrl: reader.organizationUrl, ...preview }),
    mostrarAlUsuario: [`Enviar a la papelera de Azure #${id} (${String(preview.type)}): ${String(preview.title)}`, `Estado: ${String(preview.state)} · Proyecto: ${String(preview.project)}`, "Se puede recuperar desde la papelera del proyecto."],
  };
}

/** Envía a la papelera solo si el work item sigue siendo el del preview aprobado (misma huella). */
export async function recycleWorkItem(access: Access, id: number, snapshot: string | undefined) {
  if (!snapshot) throw new LinkyError("Borrar requiere --snapshot con la huella del preview que la persona confirmó.", again(id));
  const current = await previewRecycle(access, id);
  if (current.snapshotHash !== snapshot) {
    throw new LinkyError(`La huella no coincide con #${id} tal como está ahora (otro work item o cambió desde el preview): no se borró nada. Muestra el preview de nuevo.`, again(id));
  }
  const url = `${createAzureReader(access).organizationUrl}${itemPath(id)}`;
  const headers = azureJsonHeaders(access.auth);
  const doFetch = access.fetchImpl ?? fetch;
  const del = await azureFetch(doFetch, url, { method: "DELETE", headers });
  if (!del.ok) throw new Error(`Eliminar ${id}: HTTP ${del.status} ${(await del.text()).slice(0, 200)}`);
  const check = await azureFetch(doFetch, url, { headers });
  return { ok: check.status === 404, deleted: current.preview, verify: `GET → HTTP ${check.status}`, recycleBin: true };
}
