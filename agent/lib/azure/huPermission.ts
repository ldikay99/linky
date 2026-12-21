/**
 * «Puedo crear HU»: el permiso de crear, clonar y refinar sus HU en un proyecto de Azure sin pasar por el líder.
 *
 * Se activa por proyecto y solo si Azure lo permite: `checkHuCreate` pide a Azure validar la creación de una HU
 * (`validateOnly=true`, con el token de la persona y los campos obligatorios de su equipo) y Azure no guarda nada.
 * En el CLI y el MCP locales la lista vive en ~/.linky/hu-permission.json (sin secretos); en la web la guarda el
 * servidor y llega al CLI en LINKY_ACCESS (`huProjects`, ver scope.ts). Si Azure luego niega crear una HU, el permiso
 * de ese proyecto se quita (`permisoHuRetirado` en la salida) y se ofrece pedírsela al líder.
 */
import path from "node:path";
import { linkyDataDir } from "../security/paths.js";
import { validateOrganizationUrl } from "../security/orgUrl.js";
import { readJsonFileOr, writePrivateJson } from "../storage/jsonFile.js";
import { assertAzureAuthenticated, azureAuthHeaders, AzureSessionExpiredError } from "./client.js";
import { createAzureReader, type AzureCredentials } from "./http.js";
import { HU_TYPE, huPlaceIn, setLocalHuProjects, type HuPlace } from "./scope.js";

export type HuGrant = HuPlace & { checkedAt: string };
export type HuReason = "permitido" | "sin_permiso" | "campo_obligatorio" | "campo_invalido" | "token" | "proyecto" | "error";
export type HuCheck = {
  puede: boolean;
  motivo: HuReason;
  detalle: string;
  organizacion: string;
  proyecto: string;
  /** Tipo de HU del proceso del proyecto (User Story, Product Backlog Item…). */
  tipo: string;
  /** Título con que se validó: Azure no lo guarda. */
  titulo: string;
  /** Lo que respondió Azure, tal cual (para diagnosticar; a la persona se le dice `detalle`). */
  azure?: string;
  /** Campos con problema (obligatorios sin valor o con un valor que Azure no acepta). */
  campos?: string[];
};

const file = (dataDir?: string) => path.join(linkyDataDir(dataDir), "hu-permission.json");

export async function loadHuGrants(dataDir?: string): Promise<HuGrant[]> {
  const v = await readJsonFileOr<{ proyectos?: HuGrant[] }>(file(dataDir), {});
  const list = (v.proyectos ?? []).filter((g) => g && typeof g.organizationUrl === "string" && typeof g.project === "string");
  setLocalHuProjects(list);
  return list;
}

async function saveHuGrants(list: HuGrant[], dataDir?: string): Promise<HuGrant[]> {
  await writePrivateJson(file(dataDir), { version: 1, proyectos: list });
  setLocalHuProjects(list);
  return list;
}

const same = (a: HuPlace, b: HuPlace) => huPlaceIn([a], b);

export async function grantHu(place: HuPlace, dataDir?: string): Promise<HuGrant[]> {
  const list = (await loadHuGrants(dataDir)).filter((g) => !same(g, place));
  return saveHuGrants([...list, { ...place, checkedAt: new Date().toISOString() }], dataDir);
}

/** Quita el permiso de ese proyecto. Devuelve si lo tenía. */
export async function revokeHu(place: HuPlace, dataDir?: string): Promise<boolean> {
  const list = await loadHuGrants(dataDir);
  const rest = list.filter((g) => !same(g, place));
  if (rest.length === list.length) return false;
  await saveHuGrants(rest, dataDir);
  return true;
}

/** Azure negó crear la HU por permisos (no por un campo ni por la red). */
export function isHuDenied(message: string): boolean {
  return /HTTP 403|TF237111|TF401027|TF400813|TF51011|VS403\d+|does not have permissions?|not authorized|no tiene permiso/i.test(message);
}

/** Lo que va en la salida del CLI cuando Azure negó crear una HU: la web lo lee para quitar el permiso. */
export const deniedNote = (place: HuPlace) => ({
  permisoHuRetirado: { organizacion: place.organizationUrl, proyecto: place.project },
  mensaje: `Azure ya no te deja crear HU en «${place.project}»: se quitó tu permiso «Puedo crear HU» en ese proyecto. Puedes pedírsela a tu líder.`,
});

const plainName = (s: string) => s.replace(/^.*[\\.]/, "");

function classify(status: number, text: string): Pick<HuCheck, "motivo" | "detalle" | "campos" | "azure"> {
  let message = text;
  try {
    message = String((JSON.parse(text) as { message?: unknown }).message ?? text);
  } catch {
    /* texto plano */
  }
  message = message.replace(/\s+/g, " ").trim().slice(0, 400);
  const fields = [...message.matchAll(/Rule Error for field ([^.]+?)\. Error code: ([A-Za-z, ]+)/g)];
  const azure = message || `HTTP ${status}`;
  if (status === 403 || isHuDenied(message)) return { motivo: "sin_permiso", detalle: "Azure no deja crear HU en este proyecto con ese usuario.", azure };
  if (fields.length) {
    const required = fields.filter((f) => /Required|InvalidEmpty/i.test(f[2])).map((f) => f[1].trim());
    const invalid = fields.filter((f) => !/Required|InvalidEmpty/i.test(f[2])).map((f) => f[1].trim());
    if (required.length) return { motivo: "campo_obligatorio", campos: required, detalle: `El equipo exige ${required.join(", ")} al crear una HU y Linky no encontró con qué llenarlo en sus HU recientes.`, azure };
    return { motivo: "campo_invalido", campos: invalid, detalle: `Azure no aceptó ${invalid.join(", ")} en la HU.`, azure };
  }
  if (status === 404) return { motivo: "proyecto", detalle: "Azure no encuentra ese proyecto o ese usuario no lo ve.", azure };
  return { motivo: "error", detalle: `Azure respondió HTTP ${status}${message ? `: ${message}` : ""}.`, azure };
}

type Field = { referenceName: string; name: string; alwaysRequired?: boolean; readOnly?: boolean; defaultValue?: unknown; allowedValues?: unknown[]; type?: string };

/**
 * ¿Azure deja a esta credencial crear una HU en el proyecto? Valida la creación (`validateOnly=true`) con los campos
 * obligatorios que su equipo llena (tomados de sus HU recientes): Azure revisa permisos y reglas y no guarda nada.
 */
export async function checkHuCreate(input: { organizationUrl: string; auth: AzureCredentials; project: string; fetchImpl?: typeof fetch; title?: string }): Promise<HuCheck> {
  const organizationUrl = validateOrganizationUrl(input.organizationUrl).organizationUrl;
  const project = input.project.trim();
  const titulo = input.title ?? `Comprobación de permiso ${Math.random().toString(36).slice(2, 8)}`;
  const base = { organizacion: organizationUrl, proyecto: project, titulo };
  const az = createAzureReader({ organizationUrl, auth: input.auth, fetchImpl: input.fetchImpl });
  const p = encodeURIComponent(project);
  let tipo = "User Story";
  try {
    const types = await az.get<{ value: Array<{ name: string; isDisabled?: boolean }> }>(`/${p}/_apis/wit/workitemtypes?api-version=7.1`).catch((e: unknown) => {
      if (e instanceof AzureSessionExpiredError || /HTTP 40[34]/.test(String((e as Error).message))) throw e;
      return { value: [] };
    });
    const names = types.value.filter((t) => !t.isDisabled).map((t) => t.name);
    tipo = names.find((n) => /^user story$/i.test(n)) ?? names.find((n) => HU_TYPE.test(n)) ?? tipo;
    const fields = (await az.get<{ value: Field[] }>(`/${p}/_apis/wit/workitemtypes/${encodeURIComponent(tipo)}/fields?$expand=allowedValues&api-version=7.1`)).value;
    const needed = fields.filter((f) => f.alwaysRequired && !f.readOnly && f.defaultValue == null && f.referenceName !== "System.Title");
    // Lo que su equipo pone en sus HU recientes (área y obligatorios): sale de Azure, no se inventa.
    const ids = await az.wiqlIds(`SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = '${project.replace(/'/g, "''")}' AND [System.WorkItemType] = '${tipo.replace(/'/g, "''")}' ORDER BY [System.Id] DESC`, 10).catch(() => []);
    const recent = ids.length ? await az.workItemsBatch(ids, ["System.AreaPath", ...needed.map((f) => f.referenceName)]).catch(() => []) : [];
    const common = (ref: string) => {
      const n = new Map<string, { v: unknown; n: number }>();
      for (const r of recent) {
        const v = r.fields[ref];
        if (v === undefined || v === null || v === "") continue;
        const k = JSON.stringify(v);
        n.set(k, { v, n: (n.get(k)?.n ?? 0) + 1 });
      }
      return [...n.values()].sort((a, b) => b.n - a.n)[0]?.v;
    };
    const me = needed.some((f) => f.referenceName === "System.AssignedTo") ? (await az.connectionData().catch(() => null))?.authenticatedUser.properties?.Account?.$value : undefined;
    const patch: Array<{ op: "add"; path: string; value: unknown }> = [{ op: "add", path: "/fields/System.Title", value: titulo }];
    const area = common("System.AreaPath");
    if (area) patch.push({ op: "add", path: "/fields/System.AreaPath", value: area });
    for (const f of needed) {
      if (f.referenceName === "System.AreaPath" && area) continue;
      const v = f.referenceName === "System.AssignedTo" ? me : (common(f.referenceName) ?? f.allowedValues?.[0]);
      if (v === undefined || v === null || v === "") continue;
      patch.push({ op: "add", path: `/fields/${f.referenceName}`, value: typeof v === "object" && v && "uniqueName" in v ? (v as { uniqueName: string }).uniqueName : v });
    }
    const res = await (input.fetchImpl ?? fetch)(`${organizationUrl}/${p}/_apis/wit/workitems/$${encodeURIComponent(tipo)}?validateOnly=true&api-version=7.1`, {
      method: "POST",
      headers: { ...azureAuthHeaders(input.auth), accept: "application/json", "content-type": "application/json-patch+json" },
      body: JSON.stringify(patch),
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    });
    assertAzureAuthenticated(res);
    if (res.ok) return { puede: true, motivo: "permitido", detalle: `Azure te deja crear HU (${tipo}) en «${project}». No se creó nada.`, tipo, ...base };
    const c = classify(res.status, await res.text());
    if (c.campos) {
      const names = c.campos.map((r) => fields.find((f) => f.referenceName === r || f.name === r)?.name ?? plainName(r));
      c.detalle = c.detalle.replace(c.campos.join(", "), names.join(", "));
      c.campos = names;
    }
    return { puede: false, tipo, ...c, ...base };
  } catch (e) {
    if (e instanceof AzureSessionExpiredError) return { puede: false, motivo: "token", detalle: "Azure no aceptó el token: hay que conectarlo de nuevo y volver a probar.", tipo, ...base };
    const msg = String((e as Error).message ?? e);
    const status = Number(/HTTP (\d{3})/.exec(msg)?.[1] ?? 0);
    if (status) return { puede: false, tipo, ...classify(status, msg.replace(/^.*?HTTP \d{3}\s*/, "")), ...base };
    return { puede: false, motivo: "error", detalle: `No se pudo comprobar en Azure (${msg.slice(0, 200)}).`, tipo, ...base };
  }
}
