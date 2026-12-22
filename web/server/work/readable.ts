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
  /** Los números que nombran la propuesta o los textos de Azure. */
  const named = new Set<number>();

  /** Cuáles de estas puede leer. El título debe ser el mismo: en otra organización el mismo número es otra cosa. */
  async function check(rows: Row[]): Promise<void> {
    const rest: Row[] = [];
    for (const r of rows) {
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
    /** Lee y revisa esos números. */
    async ids(list: number[]): Promise<void> {
      for (const i of list) if (i > 0) named.add(i);
      const missing = [...new Set(list)].filter((i) => i > 0 && !known.has(i));
      if (missing.length) await check(await deps.asLeader(missing).catch(() => []));
    },
    /**
     * Lo que arma Azure (un bloqueo, una vista previa) para que lo lea el asistente. Si toca algo que la persona no puede leer, no pasa
     * nada de ese texto, solo los números: un título puede ir cortado, cambiado o sin comillas.
     */
    async clean(texts: string[]): Promise<string[]> {
      await this.ids(texts.flatMap((t) => [...t.matchAll(/#(\d+)/g)].map((m) => Number(m[1]))));
      const closed = [...named].filter((i) => !can(i));
      return closed.length ? [`Toca algo que no existe o que la persona no puede ver: ${closed.slice(0, 10).map((i) => `#${i}`).join(", ")}.`] : texts;
    },
  };
}
