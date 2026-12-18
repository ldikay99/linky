/**
 * La clave maestra contra la base, igual en SQLite y PostgreSQL.
 * - Testigo: un valor cifrado con la clave cuando la base empieza a usarla (platform_settings «clave-testigo»). Al
 *   arrancar se abre; si no abre, la clave no es la de esta base y la web no arranca.
 * - Base anterior al testigo: se prueba una muestra de filas cifradas (y de bóvedas); si alguna abre, se guarda el testigo.
 * - Clave nueva (el llavero no tenía ninguna): solo se acepta, y se guarda, si la base no tiene nada cifrado.
 * También lista las filas que no abren con la clave actual y las borra (`npm run web:mantenimiento -- ilegibles`).
 * Las AAD de SEALED_TABLES son las de sealed.ts, work.ts, puente.ts y ai.ts: si una cambia allá, cambia aquí.
 */
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { openSecret as openVaultSecret } from "../../../agent/lib/security/vaultStore.js";
import { PLATFORM, UnreadableError, type KeyRing, type MasterKey, type Purpose } from "../security/crypto.js";
import { aiConnectionAad } from "./ai.js";
import type { Run } from "./work.js";

type Row = Record<string, unknown>;
type Column = { col: string; aad: (r: Row) => string; purpose?: Purpose };
/** owner: columna con la persona con cuya clave se cifró (null: la plataforma). key: columnas que identifican la fila. */
export type SealedTable = { table: string; label: string; owner: string | null; key: string[]; cols: Column[] };

const byId = (prefix: string) => (r: Row) => `${prefix}:${String(r.id)}`;
const one = (table: string, label: string, prefix: string, owner = "user_id"): SealedTable => ({ table, label, owner, key: ["id"], cols: [{ col: "body", aad: byId(prefix) }] });

/** Todo lo cifrado en la base. El primer campo de cada tabla nunca es nulo. */
export const SEALED_TABLES: SealedTable[] = [
  {
    table: "conversations",
    label: "conversaciones",
    owner: "user_id",
    key: ["id"],
    cols: [
      { col: "title", aad: byId("conv-title") },
      { col: "transcript", aad: byId("conv-transcript") },
      { col: "history", aad: byId("conv-history") },
    ],
  },
  { table: "memories", label: "memoria", owner: "user_id", key: ["id"], cols: [{ col: "text", aad: byId("mem") }, { col: "vector", aad: byId("mem-vec") }] },
  { table: "files", label: "adjuntos", owner: "user_id", key: ["id"], cols: [{ col: "name", aad: byId("file-name") }] },
  { table: "file_docs", label: "versiones de documentos", owner: "user_id", key: ["file_id"], cols: [{ col: "body", aad: (r) => `file-doc:${String(r.file_id)}` }] },
  { table: "approvals", label: "aprobaciones", owner: "user_id", key: ["id"], cols: [{ col: "input", aad: byId("approval") }] },
  {
    table: "leader_requests",
    label: "solicitudes al líder",
    owner: "from_user",
    key: ["id"],
    cols: [
      { col: "body", aad: byId("leader-request") },
      { col: "reply", aad: byId("leader-request-reply") },
    ],
  },
  one("people_messages", "mensajes entre personas", "people-message", "from_user"),
  one("automations", "automatizaciones", "automation"),
  one("automation_runs", "ejecuciones de automatizaciones", "automation-run"),
  one("notices", "avisos", "notice"),
  one("automation_templates", "plantillas de automatización", "automation-template"),
  one("automation_template_shares", "plantillas compartidas", "automation-template-share", "from_user"),
  { table: "google_bridges", label: "conexión con Google", owner: "user_id", key: ["user_id"], cols: [{ col: "body", aad: (r) => `google-bridge:${String(r.user_id)}` }] },
  { table: "google_data", label: "lo leído de Google", owner: "user_id", key: ["user_id", "kind", "day"], cols: [{ col: "body", aad: (r) => `google-data:${String(r.kind)}:${String(r.day)}` }] },
  {
    table: "google_tasks",
    label: "tareas de Google",
    owner: "user_id",
    key: ["id"],
    cols: [
      { col: "body", aad: byId("google-task") },
      { col: "result", aad: byId("google-task-result") },
    ],
  },
  one("sheets", "hojas", "sheet"),
  one("sheet_shares", "hojas compartidas", "sheet-share", "from_user"),
  { table: "chat_spaces", label: "enlace de Google Chat", owner: "user_id", key: ["user_id"], cols: [{ col: "body", aad: (r) => `chat-space:${String(r.user_id)}` }] },
  { table: "ai_connections", label: "conexiones de IA", owner: null, key: ["id"], cols: [{ col: "secret", aad: (r) => aiConnectionAad(String(r.id)), purpose: "ai-keys" }] },
];

/** Sin persona (lo de la plataforma): no tiene dueña ni Row Level Security. */
const NOBODY = "00000000-0000-0000-0000-000000000000";
const WITNESS = "clave-testigo";
const WITNESS_AAD = "clave-maestra:testigo";
const PAGE = 500;

/** Una fila que no abre: sus columnas de identificación y su primer valor cifrado (borrar solo si sigue igual). */
export type UnreadableRow = { key: unknown[]; sealed: Buffer };
export type UnreadableGroup = { tabla: string; nombre: string; persona: string | null; filas: number; total: number; rows: UnreadableRow[] };
export type UnreadableScan = { revisadas: number; grupos: UnreadableGroup[] };

export interface KeyStore {
  /** Testigo de la clave: null si la base aún no tiene. */
  keyWitness(): Promise<string | null>;
  /** Guarda el testigo cifrado con la clave actual (reemplaza el anterior). */
  writeKeyWitness(): Promise<void>;
  /** Abre una muestra de lo cifrado hasta que una fila abra: cuántas se probaron y cuántas abrieron. */
  probeSealed(opts?: { perTable?: number; maxUsers?: number }): Promise<{ checked: number; opened: number }>;
  /** Todas las filas cifradas que no abren con la clave actual, por tabla y persona. */
  unreadableRows(): Promise<UnreadableScan>;
  /** Borra esas filas si siguen iguales (una que se reescribió entre tanto no se toca). Devuelve cuántas borró. */
  deleteUnreadable(grupos: UnreadableGroup[]): Promise<number>;
}

export function keyStore(run: Run, keys: KeyRing): KeyStore {
  const sealWitness = () => keys.seal(PLATFORM, "data", WITNESS_AAD, "linky-web").toString("base64");
  const ownerOf = (t: SealedTable, r: Row) => (t.owner ? String(r[t.owner]) : PLATFORM);
  const columns = (t: SealedTable) => [...new Set([...(t.owner ? [t.owner] : []), ...t.key, ...t.cols.map((c) => c.col)])].join(", ");

  function opens(t: SealedTable, r: Row): boolean {
    for (const c of t.cols) {
      const v = r[c.col];
      if (v === null || v === undefined) continue;
      try {
        keys.open(ownerOf(t, r), c.purpose ?? "data", c.aad(r), Buffer.from(v as Uint8Array));
      } catch (e) {
        if (e instanceof UnreadableError) return false;
        throw e;
      }
    }
    return true;
  }

  const userIds = async (limit?: number) =>
    (await run(NOBODY, `SELECT id FROM users ORDER BY created_at, id${limit ? ` LIMIT ${Math.floor(limit)}` : ""}`, [])).rows.map((r) => String(r.id));

  /** Páginas de filas de una tabla: de una persona o, si es de la plataforma, todas. */
  async function page(t: SealedTable, owner: string | null, limit: number, offset: number): Promise<Row[]> {
    const order = t.key.join(", ");
    if (!t.owner) return (await run(NOBODY, `SELECT ${columns(t)} FROM ${t.table} ORDER BY ${order} LIMIT $1 OFFSET $2`, [limit, offset])).rows;
    return (await run(owner!, `SELECT ${columns(t)} FROM ${t.table} WHERE ${t.owner} = $1 ORDER BY ${order} LIMIT $2 OFFSET $3`, [owner, limit, offset])).rows;
  }

  return {
    async keyWitness() {
      const r = (await run(NOBODY, "SELECT value FROM platform_settings WHERE name = $1", [WITNESS])).rows[0];
      return r ? String(r.value) : null;
    },
    async writeKeyWitness() {
      await run(NOBODY, "INSERT INTO platform_settings (name, value, updated_at) VALUES ($1, $2, $3) ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at", [
        WITNESS,
        sealWitness(),
        Date.now(),
      ]);
    },
    async probeSealed({ perTable = 3, maxUsers = 200 } = {}) {
      const owners = await userIds(maxUsers);
      let checked = 0;
      for (const t of SEALED_TABLES) {
        for (const owner of t.owner ? owners : [null]) {
          for (const r of await page(t, owner, perTable, 0)) {
            checked++;
            if (opens(t, r)) return { checked, opened: 1 };
          }
        }
      }
      return { checked, opened: 0 };
    },
    async unreadableRows() {
      const owners = await userIds();
      let revisadas = 0;
      const grupos: UnreadableGroup[] = [];
      for (const t of SEALED_TABLES) {
        for (const owner of t.owner ? owners : [null]) {
          const rows: UnreadableRow[] = [];
          let total = 0;
          for (let offset = 0; ; offset += PAGE) {
            const batch = await page(t, owner, PAGE, offset);
            total += batch.length;
            for (const r of batch) if (!opens(t, r)) rows.push({ key: t.key.map((k) => r[k]), sealed: Buffer.from(r[t.cols[0].col] as Uint8Array) });
            if (batch.length < PAGE) break;
          }
          revisadas += total;
          if (rows.length) grupos.push({ tabla: t.table, nombre: t.label, persona: owner, filas: rows.length, total, rows });
        }
      }
      return { revisadas, grupos };
    },
    async deleteUnreadable(grupos) {
      let n = 0;
      for (const g of grupos) {
        const t = SEALED_TABLES.find((x) => x.table === g.tabla);
        if (!t) continue;
        for (const row of g.rows) {
          // Con el valor cifrado en la condición: si la persona volvió a conectar (fila nueva y legible), no se borra.
          const params: unknown[] = [...row.key, row.sealed];
          const where = [...t.key.map((k, i) => `${k} = $${i + 1}`), `${t.cols[0].col} = $${params.length}`];
          if (t.owner) where.push(`${t.owner} = $${params.push(g.persona)}`);
          n += (await run(g.persona ?? NOBODY, `DELETE FROM ${t.table} WHERE ${where.join(" AND ")}`, params)).count;
        }
      }
      return n;
    },
  };
}

/** La clave no sirve para esta base: la web no arranca y el mensaje dice qué pasó y cómo poner la correcta. */
export class MasterKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MasterKeyError";
  }
}

const GUIDE = "Guía: docs/GUIA-DE-ADMINISTRACION.md#secretos-y-clave-maestra";
const ORIGIN: Record<MasterKey["source"], string> = { env: "de LINKY_WEB_MASTER_KEY", file: "del archivo de LINKY_WEB_MASTER_KEY_FILE", keyring: "del llavero del sistema" };

export const missingKeyMessage = (where: string) =>
  `La base de Linky (${where}) ya tiene datos cifrados, pero no llegó su clave maestra: no está en LINKY_WEB_MASTER_KEY_FILE, ni en LINKY_WEB_MASTER_KEY, ni en el llavero del sistema. ` +
  `Linky no crea una clave nueva sobre datos que ya existen (los dejaría ilegibles), así que no arranca. ` +
  `Pon la clave original (32 bytes en base64) en un archivo que solo tú puedas leer y arranca con LINKY_WEB_MASTER_KEY_FILE=<ruta del archivo>, o pásala en LINKY_WEB_MASTER_KEY. ${GUIDE}`;

export const wrongKeyMessage = (where: string, source: MasterKey["source"]) =>
  `La clave maestra ${ORIGIN[source]} no abre los datos cifrados de la base de Linky (${where}): es otra clave. ` +
  `Linky no arranca para no mezclar datos cifrados con dos claves. Arranca con la clave original en LINKY_WEB_MASTER_KEY_FILE=<ruta del archivo> o en LINKY_WEB_MASTER_KEY. ` +
  `Si la original se perdió, lo cifrado con ella no se recupera; qué hacer: docs/GUIA-DE-ADMINISTRACION.md#secretos-y-clave-maestra`;

/** Bóvedas de las personas (users/<id>/linky/secrets/vault.json): ¿hay alguna?, ¿abre alguna entrada con la clave? */
async function probeVaults(dataDir: string, keys: KeyRing): Promise<{ checked: number; opened: number }> {
  const ids = await readdir(path.join(dataDir, "users")).catch(() => [] as string[]);
  let checked = 0;
  for (const id of ids) {
    const raw = await readFile(path.join(dataDir, "users", id, "linky", "secrets", "vault.json"), "utf8").catch(() => null);
    if (!raw) continue;
    let entries: Array<[string, string]>;
    try {
      entries = Object.entries(JSON.parse(raw) as Record<string, string>).slice(0, 3);
    } catch {
      continue;
    }
    for (const [name, sealed] of entries) {
      checked++;
      try {
        openVaultSecret(keys.key(id, "vault"), name, sealed);
        return { checked, opened: 1 };
      } catch {
        // otra clave: sigue con la siguiente
      }
    }
  }
  return { checked, opened: 0 };
}

export type KeyCheck = { estado: "testigo" | "muestra" | "nueva" | "vacia"; probadas?: number };

/**
 * Comprueba la clave contra la base antes de servir nada. `where`: la base, para el mensaje. Lanza MasterKeyError si
 * falta la clave de una base con datos o si la clave no los abre. Una clave nueva se guarda solo con la base vacía.
 */
export async function checkMasterKey(store: KeyStore, keys: KeyRing, master: MasterKey, opts: { dataDir: string; where: string }): Promise<KeyCheck> {
  const witness = await store.keyWitness();
  if (witness) {
    if (master.save) throw new MasterKeyError(missingKeyMessage(opts.where));
    try {
      keys.open(PLATFORM, "data", WITNESS_AAD, Buffer.from(witness, "base64"));
    } catch (e) {
      if (e instanceof UnreadableError) throw new MasterKeyError(wrongKeyMessage(opts.where, master.source));
      throw e;
    }
    return { estado: "testigo" };
  }
  let probe = await store.probeSealed();
  if (!probe.opened) {
    const vaults = await probeVaults(opts.dataDir, keys);
    probe = { checked: probe.checked + vaults.checked, opened: vaults.opened };
  }
  if (probe.checked) {
    if (master.save) throw new MasterKeyError(missingKeyMessage(opts.where));
    if (!probe.opened) throw new MasterKeyError(wrongKeyMessage(opts.where, master.source));
    await store.writeKeyWitness();
    return { estado: "muestra", probadas: probe.checked };
  }
  // Base sin nada cifrado: la clave (nueva o la que llegó) queda como la de la base.
  if (master.save) await master.save();
  await store.writeKeyWitness();
  return { estado: master.save ? "nueva" : "vacia" };
}
