/**
 * Azure para las automatizaciones: buscar, vista previa y aplicar, con el mismo CLI, la credencial y el alcance de su
 * dueña. Aplicar exige la huella de la vista previa, como en el panel.
 */
import { randomUUID } from "node:crypto";
import { rm, stat } from "node:fs/promises";
import path from "node:path";
import { loadAzureOrgs } from "../../../agent/lib/azure/orgs.js";
import { profileReady } from "../../../agent/lib/profile/auto.js";
import { loadProfile } from "../../../agent/lib/profile/store.js";
import type { AzureApplied, AzureDetail, AzureRow } from "../../shared/protocol.js";
import { NO_SALIO, SI_ES_ERROR } from "../../shared/uso.js";
import { expected } from "../errors.js";
import { cliError } from "../linky/cliError.js";
import { cli, type Workspace } from "../linky/workspace.js";
import type { Store, UserRow } from "../store/db.js";
import type { Revision, Uso } from "../uso/index.js";
import { textosDeArchivo } from "../uso/salientes.js";

/** `sinPersona`: a quién no se encontró en Azure; lo nuevo quedó sin asignar o a quien tiene la credencial. */
export type Plan = { file: string; snapshot: string; lines: string[]; avisos: string[]; sinPersona: string[] };
export type WorkAction = Record<string, unknown>;

export const dropPlan = (file: string) => rm(file, { force: true }).catch(() => undefined);

export const DANINO = `${NO_SALIO} ${SI_ES_ERROR}`;

/** Azure simulado (pruebas): ni organización ni perfil hacen falta. El CLI hereda el entorno del servidor, así que cuenta el de los dos. */
const simulated = (ws: Workspace) => (ws.env.LINKY_AZURE_MODE ?? process.env.LINKY_AZURE_MODE) === "mock";

const BAD_TOKEN = "Tu token de Azure no funciona (venció, lo revocaron o le faltan permisos): conéctalo de nuevo en Conectores.";
/** Lo que responde el CLI cuando el problema es el token y no Azure (ver agent/lib/azure/client.ts y access.ts). */
const isBadToken = (text: string) => /AZURE_AUTH_INVALID|credencial no válida|ya no funciona|Sin acceso a|HTTP 40[13]/i.test(text);
/** Cada cuánto se vuelve a mirar por detrás un perfil que no se pudo armar. */
const RETRY_MS = 10 * 60_000;

export function azureWork(store: Store, workspaceFor: (u: UserRow) => Workspace, uso?: Uso) {
  /** Por persona: lo último que se supo al armar su perfil. `rev`: su lista de organizaciones; al reconectar cambia y se mira otra vez. */
  const seen = new Map<string, { at: number; rev: number; run: Promise<string | null>; problem: string | null }>();

  /** Arma el perfil con lo que lee el token. Solo un token que no sirve es un problema: si Azure no contesta, se sigue. */
  function repair(user: UserRow, ws: Workspace, rev: number): Promise<string | null> {
    const run = cli(ws, ["profile"], { timeoutMs: 120_000 }).then((r) => (!r.ok && isBadToken(r.text) ? BAD_TOKEN : null), () => null);
    const entry = { at: Date.now(), rev, run, problem: seen.get(user.id)?.rev === rev ? seen.get(user.id)!.problem : null };
    seen.set(user.id, entry);
    return run.then((problem) => (entry.problem = problem));
  }
  /** Lo último que se supo con estas organizaciones; `fresh`, si es reciente. */
  async function known(user: UserRow, ws: Workspace) {
    const rev = await stat(path.join(ws.linkyDir, "azure-orgs.json")).then((s) => s.mtimeMs, () => 0);
    const last = seen.get(user.id)?.rev === rev ? seen.get(user.id)! : null;
    return { rev, last, fresh: last && Date.now() - last.at < RETRY_MS ? last : null };
  }

  return {
    /**
     * Lo que impide usar Azure con la credencial de la persona: que no lo haya conectado o que su token no funcione. null:
     * nada. Si aún no tiene perfil, se arma en ese momento. `wait` false: responde con lo que ya se sabe y lo arma por detrás.
     */
    async missing(user: UserRow, wait = true): Promise<string | null> {
      const ws = workspaceFor(user);
      if (simulated(ws)) return null;
      const orgs = await loadAzureOrgs(ws.linkyDir).catch(() => ({ orgs: [] }));
      if (!orgs.orgs.length) return "No has conectado Azure: conéctalo en Conectores.";
      if (await profileReady(ws.linkyDir).catch(() => false)) return null;
      const { rev, last, fresh } = await known(user, ws);
      if (wait) return fresh && !fresh.problem ? fresh.run : repair(user, ws, rev);
      if (!fresh) void repair(user, ws, rev);
      return last?.problem ?? null;
    },
    /** ¿Tiene en Linky una credencial de Azure con la que leer? */
    async reads(user: UserRow): Promise<boolean> {
      const ws = workspaceFor(user);
      return simulated(ws) || (await loadAzureOrgs(ws.linkyDir).catch(() => ({ orgs: [] }))).orgs.length > 0;
    },
    /**
     * Quién es la persona en Azure según su token; si su perfil aún no lo tiene, se lee en ese momento. Lo que ella edita
     * (su nombre) no cuenta: no es una identidad.
     */
    async ownAccount(user: UserRow): Promise<string[]> {
      const ws = workspaceFor(user);
      if (simulated(ws)) return [];
      const identity = () => loadProfile(ws.linkyDir).then((p) => p?.azure.identity, () => undefined);
      let me = await identity();
      if (!me && (await this.reads(user))) {
        const { rev, fresh } = await known(user, ws);
        await (fresh?.run ?? repair(user, ws, rev));
        me = await identity();
      }
      return [me?.uniqueName, me?.displayName].filter((x): x is string => Boolean(x?.trim()));
    },
    /** El texto de una propuesta, antes de aplicarla. Sin poder leerla o revisarla, no se aplica sola. */
    async check(user: UserRow, file: string, consulta = true): Promise<Revision> {
      if (!uso) return "bien";
      const t = await textosDeArchivo(file);
      return t ? uso.salida(user.id, "azure_manage_apply", "Automatización en Azure", t, consulta) : "sin_revisar";
    },
    async find(user: UserRow, args: string[]): Promise<AzureRow[]> {
      const r = await cli(workspaceFor(user), ["azure", "find", "--limit=200", ...args], { timeoutMs: 120_000 });
      const items = (r.json as { items?: AzureRow[] } | null)?.items;
      if (!r.ok || !items) throw expected(cliError(r.text), 422);
      return items;
    },
    /** Una HU o Task con sus comentarios, adjuntos y enlaces (solo lectura). */
    async item(user: UserRow, id: number): Promise<AzureDetail> {
      const r = await cli(workspaceFor(user), ["azure", "item", `--id=${id}`], { timeoutMs: 120_000 });
      const it = r.ok ? (r.json as AzureDetail | null) : null;
      if (!it?.id) throw expected(cliError(r.text), 422);
      return { ...it, comentarios: it.comentarios ?? [], adjuntos: it.adjuntos ?? [], enlaces: it.enlaces ?? [], prs: it.prs ?? [] };
    },
    /** Las fechas de los sprints del proyecto de la persona (para «cuando empiece o termine un sprint»). */
    async sprints(user: UserRow): Promise<Array<{ nombre: string; inicio: string; fin: string }>> {
      const r = await cli(workspaceFor(user), ["azure", "board"], { timeoutMs: 120_000 });
      const j = r.json as { sprints?: Array<{ nombre: string; inicio: string; fin: string }> } | null;
      if (!r.ok || !j?.sprints) throw expected(cliError(r.text), 422);
      return j.sprints.filter((x) => x.inicio && x.fin).map(({ nombre, inicio, fin }) => ({ nombre, inicio, fin }));
    },
    /** Las Tasks propias que hoy incumplen cada una de esas reglas del área (report rules, solo lectura). `today` solo lo usa el Azure simulado. */
    async failing(user: UserRow, codes: string[], today: string): Promise<Record<string, number[]>> {
      const r = await cli(workspaceFor(user), ["report", "rules", `--today=${today}`], { timeoutMs: 180_000 });
      const j = r.json as { reglas?: Array<{ codigo: string; estado: string; hallazgos: Array<{ tasks?: number[] }> }> } | null;
      if (!r.ok || !j?.reglas) throw expected(cliError(r.text), 422);
      return Object.fromEntries(codes.map((c) => [c, [...new Set((j.reglas!.find((x) => x.codigo === c)?.hallazgos ?? []).flatMap((h) => h.tasks ?? []))].sort((a, b) => a - b)]));
    },
    /** Una HU sin cerrar que la persona puede ver: suya, de su equipo, o de otros pero con Tasks de su equipo. */
    async openHu(user: UserRow, id: number): Promise<{ id: number } | null> {
      const mine = await this.find(user, [`--ids=${id}`, "--type=hu", "--state=abiertos"]);
      if (mine[0]) return { id };
      const r = await cli(workspaceFor(user), ["azure", "item", `--id=${id}`], { timeoutMs: 60_000 });
      const it = r.ok ? (r.json as AzureRow | null) : null;
      return it && /user story|historia|backlog|require/i.test(it.tipo) && it.fase !== "cerrado" && it.fase !== "removido" ? { id } : null;
    },
    /** Vista previa de unos cambios. `blocked`: por qué no se pueden hacer; sin plan ni bloqueos, no hay nada que cambiar. */
    async preview(user: UserRow, actions: WorkAction[]): Promise<{ plan: Plan | null; blocked: string[] }> {
      const ws = workspaceFor(user);
      const file = path.join(ws.scratchDir, `automatizacion-${randomUUID()}.json`);
      const r = await cli(ws, ["azure", "manage", "preview", `--actions=${JSON.stringify(actions)}`, `--out=${file}`], { timeoutMs: 180_000 });
      const j = r.json as { snapshotHash?: string; mostrarAlUsuario?: string[]; avisos?: string[]; blockers?: string[]; sinPersona?: string[] } | null;
      if (!j?.snapshotHash) throw expected(cliError(r.text), 422);
      if (j.blockers?.length || !j.mostrarAlUsuario?.length) {
        await dropPlan(file);
        return { plan: null, blocked: j.blockers ?? [] };
      }
      return { plan: { file, snapshot: j.snapshotHash, lines: j.mostrarAlUsuario, avisos: j.avisos ?? [], sinPersona: j.sinPersona ?? [] }, blocked: [] };
    },
    /** Lo que iría a la papelera de Azure y su huella. */
    async trash(user: UserRow, id: number): Promise<{ snapshot: string; lines: string[] }> {
      const r = await cli(workspaceFor(user), ["azure", "delete", `--id=${id}`], { timeoutMs: 60_000 });
      const j = r.json as { snapshotHash?: string; mostrarAlUsuario?: string[] } | null;
      if (!r.ok || !j?.snapshotHash) throw expected(cliError(r.text), 422);
      return { snapshot: j.snapshotHash, lines: (j.mostrarAlUsuario ?? []).slice(0, 1) };
    },
    /** Envía a la papelera exactamente lo que se mostró. Lo que no se pudo queda dicho, sin frenar lo demás. */
    async recycle(user: UserRow, list: Array<{ id: number; snapshot: string }>): Promise<AzureApplied["resultados"]> {
      const out: AzureApplied["resultados"] = [];
      for (const { id, snapshot } of list) {
        const r = await cli(workspaceFor(user), ["azure", "delete", `--id=${id}`, "--approve", `--snapshot=${snapshot}`], { timeoutMs: 60_000 });
        const ok = r.ok && (r.json as { ok?: boolean } | null)?.ok === true;
        out.push({ ok, id, detalle: ok ? `#${id} quedó en la papelera de Azure` : `#${id} no se borró: ${cliError(r.text)}` });
      }
      await store.audit(user.id, "automation.azure", `${out.filter((x) => x.ok).length} de ${out.length} a la papelera`);
      return out;
    },
    async apply(user: UserRow, file: string, snapshot: string): Promise<AzureApplied> {
      if ((await this.check(user, file, false)) === "danino") {
        await dropPlan(file);
        throw expected(DANINO, 422);
      }
      const r = await cli(workspaceFor(user), ["azure", "manage", "apply", "--approve", `--snapshot=${snapshot}`, `--preview=${file}`], { timeoutMs: 300_000 });
      await dropPlan(file);
      const j = r.json as AzureApplied | null;
      if (!j?.resultados) throw expected(cliError(r.text), 422);
      await store.audit(user.id, "automation.azure", `${j.resultados.filter((x) => x.ok).length} de ${j.resultados.length} cambios`);
      return j;
    },
  };
}

/** Lo que quedó, una línea por cambio. */
export const outcomeOf = (r: AzureApplied) => r.resultados.map((x) => `${x.ok ? "" : "No quedó: "}${x.id && !x.detalle.includes(`#${x.id}`) ? `#${x.id} ` : ""}${x.detalle}`);
