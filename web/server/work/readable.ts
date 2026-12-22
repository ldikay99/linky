/**
 * Lo que se busca en Azure con la credencial del líder para atender a otra persona: a ella solo le llega lo que su propio Azure
 * le deja leer (o lo que tiene asignado). De lo demás el asistente ve el número y nada más, así que no lo puede contar.
 */
import type { AzureRow } from "../../shared/protocol.js";

type Row = Pick<AzureRow, "id" | "titulo"> & { correo?: string | null; persona?: string };
export type Readable = ReturnType<typeof readableBy>;

/** `asReader`: esos números leídos con la credencial de quien pide (null: no tiene Azure en Linky). `asLeader`: con la del líder. */
export function readableBy(deps: { accounts: string[]; asReader: ((ids: number[]) => Promise<Row[]>) | null; asLeader: (ids: number[]) => Promise<Row[]> }) {
  const plain = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
  const mine = new Set(deps.accounts.map(plain));
  const known = new Map<number, boolean>();
  const titles = new Map<number, string>();

  /** Cuáles de estas puede leer. El título debe ser el mismo: en otra organización el mismo número es otra cosa. */
  async function check(rows: Row[]): Promise<void> {
    const rest: Row[] = [];
    for (const r of rows) {
      titles.set(r.id, r.titulo);
      if (known.has(r.id)) continue;
      if (r.correo && mine.has(plain(r.correo))) known.set(r.id, true);
      else rest.push(r);
    }
    if (!rest.length) return;
    const own = deps.asReader ? await deps.asReader(rest.map((r) => r.id)).catch(() => []) : [];
    const read = new Map(own.map((r) => [r.id, r.titulo]));
    for (const r of rest) known.set(r.id, read.get(r.id) === r.titulo);
  }
  const can = (id: number) => known.get(id) === true;

  return {
    check,
    can,
    /** Un texto que arma Azure (un bloqueo, una vista previa) sin los títulos de lo que la persona no puede leer. */
    async clean(texts: string[]): Promise<string[]> {
      const ids = [...new Set(texts.flatMap((t) => [...t.matchAll(/#(\d+)/g)].map((m) => Number(m[1]))))];
      const missing = ids.filter((i) => !known.has(i));
      if (missing.length) await check(await deps.asLeader(missing).catch(() => []));
      const hidden = [...titles].filter(([i, t]) => t && !can(i)).map(([, t]) => t);
      return texts.map((t) => hidden.reduce((s, x) => s.replaceAll(x, "(reservado)"), t));
    },
  };
}
