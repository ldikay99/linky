/**
 * Búsqueda en la memoria hecha en la base (BM25 sobre huellas HMAC por persona) en SQLite y PostgreSQL:
 * aislamiento entre personas, palabras y significado, paginación, borrado del índice, reindexado de lo anterior y
 * paridad entre los dos motores.
 */
import { randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MockEmbeddingModelV4 } from "ai/test";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { bm25, createMemory } from "../server/memory/memory.js";
import { KeyRing } from "../server/security/crypto.js";
import { MEMORY_SEARCH_MAX, type MemoryKind, type OpenedStore } from "../server/store/db.js";
import { SQLITE_FILE } from "../server/store/sqlite.js";
import { BACKENDS, PG, closeTestStores, dropTestSchemas, openTestStore, rawPool, type Backend, type TestStore } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

/** Consulta directa a la base, como la vería alguien con acceso a ella (en PostgreSQL, con la persona fijada). */
async function raw<T = Record<string, unknown>>(t: TestStore, userId: string | null, sql: { sqlite: string; postgres: string }, params: unknown[] = []): Promise<T[]> {
  if (t.backend === "sqlite") {
    const db = new DatabaseSync(path.join(t.dir, SQLITE_FILE));
    try {
      return db.prepare(sql.sqlite).all(...(params as never[])) as T[];
    } finally {
      db.close();
    }
  }
  const pool = rawPool(t.schema);
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    if (userId) await c.query("SELECT set_config('linky.user_id', $1, true)", [userId]);
    const rows = (await c.query(sql.postgres, params)).rows as T[];
    await c.query("COMMIT");
    return rows;
  } finally {
    c.release();
    await pool.end();
  }
}

const termRows = async (t: TestStore, userId: string) =>
  Number((await raw<{ n: number }>(t, userId, { sqlite: "SELECT count(*) AS n FROM memory_terms WHERE user_id = ?", postgres: "SELECT count(*)::int AS n FROM memory_terms WHERE user_id = $1" }, [userId]))[0].n);

/** Embeddings de prueba: cada dimensión es un tema; un texto sin palabras en común con la consulta puede estar cerca. */
const TOPICS = [/vacacion|libres|descanso/i, /hora|ripor|jornada/i, /reunion|daily|comite/i];
const embedder = () =>
  new MockEmbeddingModelV4({
    doEmbed: async ({ values }) =>
      ({ embeddings: values.map((v) => TOPICS.map((re) => (re.test(v.normalize("NFD").replace(/[̀-ͯ]/g, "")) ? 1 : 0.01))), warnings: [] }) as never,
  });

async function add(store: OpenedStore, userId: string, kind: MemoryKind, text: string, conversationId: string | null = null, vector: number[] | null = null) {
  const id = randomUUID();
  await store.addMemory({ id, userId, kind, conversationId, text, vector });
  return id;
}

describe.each(BACKENDS)("búsqueda de la memoria en la base (%s)", (backend: Backend) => {
  it("cada persona solo encuentra lo suyo, aunque use las mismas palabras", async () => {
    const t = await openTestStore(backend);
    const a = await t.store.createUser("A", null, "usuario");
    const b = await t.store.createUser("B", null, "usuario");
    const convA = await t.store.createConversation(a.id, "PQRD");
    await add(t.store, a.id, "fact", "Las Tasks de PQRD llevan la etiqueta LUCIA RIOS");
    await add(t.store, a.id, "chunk", "Persona: registra PQRD\nLinky: Creé la Task 565722", convA);
    await add(t.store, b.id, "fact", "Las Tasks de PQRD de B van con 005-SGDEA");

    const ofA = await t.store.searchMemories(a.id, "tasks PQRD", { limit: 10 });
    expect(ofA.map((h) => h.text).sort()).toEqual(["Las Tasks de PQRD llevan la etiqueta LUCIA RIOS", "Persona: registra PQRD\nLinky: Creé la Task 565722"]);
    expect(ofA.every((h) => h.lexical > 0)).toBe(true);
    expect((await t.store.searchMemories(b.id, "tasks PQRD", { limit: 10 })).map((h) => h.text)).toEqual(["Las Tasks de PQRD de B van con 005-SGDEA"]);
    expect(await t.store.searchMemories(b.id, "LUCIA RIOS 565722", { limit: 10 })).toEqual([]);
    // Filtros: tipo y conversación actual.
    expect((await t.store.searchMemories(a.id, "PQRD", { limit: 10, kind: "chunk" })).map((h) => h.kind)).toEqual(["chunk"]);
    expect((await t.store.searchMemories(a.id, "PQRD", { limit: 10, excludeConversation: convA })).map((h) => h.kind)).toEqual(["fact"]);

    // La misma palabra da huellas distintas en cada persona: el índice no deja cruzar personas.
    const terms = async (userId: string) =>
      new Set(
        (await raw<{ term: Uint8Array }>(t, userId, { sqlite: "SELECT term FROM memory_terms WHERE user_id = ?", postgres: "SELECT term FROM memory_terms WHERE user_id = $1" }, [userId])).map((r) =>
          Buffer.from(r.term).toString("hex"),
        ),
      );
    const [ta, tb] = [await terms(a.id), await terms(b.id)];
    expect(ta.size).toBeGreaterThan(0);
    expect([...ta].filter((h) => tb.has(h))).toEqual([]);
  });

  it("el puntaje BM25 de la base es el de la fórmula de referencia, con paginación y tope", async () => {
    const t = await openTestStore(backend);
    const u = await t.store.createUser("Persona", null, "usuario");
    const docs = [
      "Ripor se llena a las 18:00 con las horas del día",
      "Las horas de la reunión diaria van a la Task de reuniones",
      "Horas, horas y más horas: la jornada es de 8,5 horas",
      "La HU de PQRD tiene la Task de observaciones",
      "Reunión de comité los martes",
    ];
    for (const d of docs) await add(t.store, u.id, "fact", d);
    const query = "horas reunión";
    const reference = bm25(query, docs);
    const hits = await t.store.searchMemories(u.id, query, { limit: 10 });
    expect(hits).toHaveLength(reference.filter((s) => s > 0).length);
    for (const h of hits) expect(h.lexical).toBeCloseTo(reference[docs.indexOf(h.text)], 9);
    expect(hits.map((h) => h.lexical)).toEqual([...hits.map((h) => h.lexical)].sort((x, y) => y - x));

    const page1 = await t.store.searchMemories(u.id, query, { limit: 2 });
    const page2 = await t.store.searchMemories(u.id, query, { limit: 2, offset: 2 });
    expect([...page1, ...page2].map((h) => h.id)).toEqual(hits.slice(0, 4).map((h) => h.id));
    expect(await t.store.searchMemories(u.id, query, { limit: 0 })).toEqual([]);
    expect(await t.store.searchMemories(u.id, "de la con", { limit: 10 })).toEqual([]); // solo palabras vacías

    for (let i = 0; i < MEMORY_SEARCH_MAX + 5; i += 50) {
      await Promise.all(Array.from({ length: 50 }, (_, j) => add(t.store, u.id, "fact", `nota ${i + j} sobre tope`)));
    }
    expect(await t.store.searchMemories(u.id, "tope", { limit: 10_000 })).toHaveLength(MEMORY_SEARCH_MAX);
  });

  it("recuerdos duplicados se detectan por su huella, sin descifrar los demás", async () => {
    const t = await openTestStore(backend);
    const u = await t.store.createUser("Persona", null, "usuario");
    const other = await t.store.createUser("Otra", null, "usuario");
    const memory = createMemory(t.store, null);
    const first = await memory.remember(u.id, "Las Tasks de IA llevan LUCIA RIOS");
    expect(await memory.remember(u.id, "las tasks de ía llevan Lucía Ríos")).toEqual({ ok: true, id: first.id, duplicate: true });
    expect((await memory.remember(other.id, "Las Tasks de IA llevan LUCIA RIOS")).duplicate).toBeUndefined();
    const conv = await t.store.createConversation(u.id, "x");
    await add(t.store, u.id, "chunk", "Las Tasks de IA llevan LUCIA RIOS", conv); // un fragmento no cuenta como recuerdo
    expect(await t.store.findFact(u.id, "Las Tasks de IA llevan LUCIA RIOS")).toBe(first.id);
  });

  it("búsqueda semántica: encuentra por significado lo que no comparte palabras, sobre candidatos acotados", async () => {
    const t = await openTestStore(backend);
    const u = await t.store.createUser("Persona", null, "usuario");
    const other = await t.store.createUser("Otra", null, "usuario");
    const conv = await t.store.createConversation(u.id, "plan");
    const withVectors = createMemory(t.store, embedder());
    await withVectors.remember(u.id, "Pidió días libres la semana de diciembre");
    await withVectors.remember(u.id, "Ripor se llena con la jornada completa");
    await withVectors.indexTurn(u.id, conv, "¿cuándo es el comité?", "La daily es a las 9 y el comité los martes.");
    await withVectors.remember(other.id, "Sus días libres son en enero");

    const hits = await withVectors.search(u.id, "vacaciones");
    expect(hits[0].text).toBe("Pidió días libres la semana de diciembre");
    expect(hits.some((h) => h.text.includes("enero"))).toBe(false);
    expect((await withVectors.search(u.id, "reuniones")).map((h) => h.kind)).toEqual(["chunk"]);
    // Sin embeddings, solo palabras: "vacaciones" no aparece en ningún texto.
    expect(await createMemory(t.store, null).search(u.id, "vacaciones")).toEqual([]);
    // Palabras exactas siguen ganando aunque haya vectores.
    expect((await withVectors.search(u.id, "Ripor"))[0].text).toBe("Ripor se llena con la jornada completa");
    // Los recientes con vector entran como candidatos con puntaje léxico 0 y respetan el tope.
    const cands = await t.store.searchMemories(u.id, "vacaciones", { limit: 5, recent: 2 });
    expect(cands).toHaveLength(2);
    expect(cands.every((c) => c.lexical === 0 && c.vector?.length === 3)).toBe(true);
  });

  it("borrar un recuerdo, una conversación o todos mis datos borra su índice, y nada de otra persona", async () => {
    const t = await openTestStore(backend);
    const a = await t.store.createUser("A", null, "usuario");
    const b = await t.store.createUser("B", null, "usuario");
    const fact = await add(t.store, a.id, "fact", "Prefiere descripciones cortas y claras");
    const conv = await t.store.createConversation(a.id, "uno");
    await add(t.store, a.id, "chunk", "Persona: registra la Task de observaciones", conv);
    await add(t.store, a.id, "fact", "Menciona a su líder en el chat", null, [0.1, 0.2]);
    await add(t.store, b.id, "fact", "B prefiere descripciones largas");
    const before = await termRows(t, a.id);
    expect(before).toBeGreaterThan(0);

    expect(await t.store.deleteMemory(a.id, fact)).toBe(true);
    expect(await t.store.searchMemories(a.id, "descripciones", { limit: 10 })).toEqual([]);
    expect(await t.store.deleteConversation(a.id, conv)).toBe(true);
    expect(await t.store.searchMemories(a.id, "observaciones", { limit: 10 })).toEqual([]);
    expect(await termRows(t, a.id)).toBeLessThan(before);

    expect(await t.store.deleteUserData(a.id)).toEqual({ conversations: 0, memories: 1, files: 0 });
    expect(await termRows(t, a.id)).toBe(0);
    expect(await t.store.searchMemories(a.id, "líder chat", { limit: 10, recent: 10 })).toEqual([]);
    expect((await t.store.searchMemories(b.id, "descripciones", { limit: 10 })).map((h) => h.text)).toEqual(["B prefiere descripciones largas"]);
    expect(await termRows(t, b.id)).toBeGreaterThan(0);
  });

  it("la memoria de antes del índice se indexa al arrancar, una sola vez", async () => {
    const t = await openTestStore(backend);
    const u = await t.store.createUser("Persona", null, "usuario");
    const broken = await t.store.createUser("Con un dato dañado", null, "usuario");
    const conv = await t.store.createConversation(u.id, "uno");
    const fact = await add(t.store, u.id, "fact", "Las Tasks de PQRD llevan LUCIA RIOS");
    await add(t.store, u.id, "chunk", "Persona: registra PQRD\nLinky: listo", conv);
    const bad = await add(t.store, broken.id, "fact", "se dañará");
    expect(t.store.reindexed).toEqual({ indexed: 0, failed: 0 });
    // Como quedaban antes de 0006: sin términos, sin largo y sin huella.
    for (const id of [u.id, broken.id]) {
      await raw(t, id, { sqlite: "DELETE FROM memory_terms WHERE user_id = ?", postgres: "DELETE FROM memory_terms WHERE user_id = $1" }, [id]);
      await raw(t, id, { sqlite: "UPDATE memories SET terms = NULL, digest = NULL WHERE user_id = ?", postgres: "UPDATE memories SET terms = NULL, digest = NULL WHERE user_id = $1" }, [id]);
    }
    await raw(t, broken.id, { sqlite: "UPDATE memories SET text = ? WHERE id = ?", postgres: "UPDATE memories SET text = $1 WHERE id = $2" }, [randomBytes(40), bad]);
    expect(await t.store.searchMemories(u.id, "PQRD", { limit: 10 })).toEqual([]);
    await t.store.close();

    const again = await openTestStore(backend, { keys: t.keys, dir: t.dir, schema: t.schema });
    expect(again.store.reindexed).toEqual({ indexed: 2, failed: 1 });
    const indexed = await termRows(again, u.id);
    expect((await again.store.searchMemories(u.id, "PQRD", { limit: 10 })).map((h) => h.kind).sort()).toEqual(["chunk", "fact"]);
    expect(await again.store.findFact(u.id, "las tasks de pqrd llevan lucía ríos")).toBe(fact);
    await again.store.close();

    const third = await openTestStore(backend, { keys: t.keys, dir: t.dir, schema: t.schema });
    expect(third.store.reindexed).toEqual({ indexed: 0, failed: 1 }); // lo dañado se reintenta, lo demás no se repite
    expect(await termRows(third, u.id)).toBe(indexed);
  });

  it("el índice no guarda palabras: solo huellas de 16 bytes y conteos", async () => {
    const t = await openTestStore(backend);
    const u = await t.store.createUser("Persona", null, "usuario");
    await add(t.store, u.id, "fact", "Confidencialñandú aparece dos veces: confidencialñandú");
    const rows = await raw<{ term: Uint8Array; tf: number }>(t, u.id, { sqlite: "SELECT term, tf FROM memory_terms WHERE user_id = ?", postgres: "SELECT term, tf FROM memory_terms WHERE user_id = $1" }, [u.id]);
    expect(rows.map((r) => Buffer.from(r.term).length)).toEqual(rows.map(() => 16));
    expect(rows.map((r) => Number(r.tf)).sort()).toEqual([1, 1, 1, 2]);
    for (const r of rows) for (const w of ["confidencialnandu", "aparece", "veces"]) expect(Buffer.from(r.term).includes(Buffer.from(w))).toBe(false);
  });
});

describe.skipIf(!PG)(`paridad de la búsqueda SQLite / PostgreSQL${PG ? "" : " (saltadas: falta LINKY_TEST_DATABASE_URL)"}`, () => {
  it("los dos almacenes dan los mismos resultados y puntajes", async () => {
    const keys = new KeyRing(randomBytes(32));
    const texts: Array<[MemoryKind, string]> = [
      ["fact", "Las Tasks de PQRD llevan la etiqueta LUCIA RIOS y 005-SGDEA"],
      ["fact", "Ripor se llena a las 18:00 con las horas del día"],
      ["chunk", "Persona: registra lo de observaciones de PQRD\nLinky: Creé la Task 565722 con 4 horas bajo la HU 560365."],
      ["chunk", "Persona: ¿cuántas horas llevo?\nLinky: Llevas 6 horas en Azure y faltan 2,5 horas."],
      ["fact", "La reunión diaria va a la Task de reuniones del sprint"],
    ];
    const results: Record<Backend, Array<Array<[string, number]>>> = { sqlite: [], postgres: [] };
    for (const backend of ["sqlite", "postgres"] as const) {
      const { store } = await openTestStore(backend, { keys });
      const u = await store.createUser("Persona", null, "usuario");
      const conv = await store.createConversation(u.id, "uno");
      for (const [kind, text] of texts) await add(store, u.id, kind, text, kind === "chunk" ? conv : null);
      for (const [query, kind] of [["PQRD tasks", undefined], ["horas", undefined], ["horas", "chunk"], ["reunión sprint 565722", undefined]] as const) {
        const hits = await store.searchMemories(u.id, query, { limit: 10, kind });
        // Mismo orden por puntaje; entre empates, por texto (las fechas de alta difieren entre motores).
        const ranked = hits.map((h): [string, number] => [h.text, Number(h.lexical.toFixed(9))]).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
        results[backend].push(ranked);
      }
    }
    expect(results.postgres).toEqual(results.sqlite);
    expect(results.sqlite.every((r) => r.length > 0)).toBe(true);
  });

  it("PostgreSQL: dos instancias que arrancan a la vez indexan cada fila una sola vez", async () => {
    const t = await openTestStore("postgres");
    const u = await t.store.createUser("Persona", null, "usuario");
    for (let i = 0; i < 450; i += 50) await Promise.all(Array.from({ length: 50 }, (_, j) => add(t.store, u.id, "fact", `recuerdo ${i + j} sobre tareas`)));
    const fresh = await termRows(t, u.id);
    await raw(t, u.id, { sqlite: "", postgres: "DELETE FROM memory_terms WHERE user_id = $1" }, [u.id]);
    await raw(t, u.id, { sqlite: "", postgres: "UPDATE memories SET terms = NULL, digest = NULL WHERE user_id = $1" }, [u.id]);
    await t.store.close();
    const [one, two] = await Promise.all([openTestStore("postgres", { keys: t.keys, schema: t.schema }), openTestStore("postgres", { keys: t.keys, schema: t.schema })]);
    expect(one.store.reindexed.indexed + two.store.reindexed.indexed).toBe(450);
    expect(await termRows(one, u.id)).toBe(fresh);
    expect(await one.store.searchMemories(u.id, "tareas", { limit: 500 })).toHaveLength(450);
  });
});
