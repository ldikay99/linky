/**
 * Doble de la sesión de Ripor (Supabase) con sus reglas: el token de acceso dura una hora; el de renovación sirve una vez; se
 * perdona repetirlo dentro de `reuseMs` (10 s) o si es el padre del vigente (la respuesta se perdió); cualquier otro uso repetido
 * cierra la sesión completa. `ripor()` es el servidor de ripor.co: renueva cuando al de acceso le quedan menos de 90 segundos.
 */
export const AUTH_COOKIE = "sb-" + "demoref" + "-auth-token";

export function fakeSupabase(opts: { now?: () => number; reuseMs?: number; email?: string } = {}) {
  const now = opts.now ?? Date.now;
  const reuseMs = opts.reuseMs ?? 10_000;
  type Token = { session: number; id: string; parent: string | null; usedAt: number | null; accessUntil: number };
  const tokens = new Map<string, Token>();
  const active = new Map<number, string>();
  const closed = new Set<number>();
  let n = 0;
  const stats = { refreshes: 0, reuses: 0 };
  const issue = (session: number, parent: string | null): Token => {
    const t: Token = { session, id: `r${++n}-${Math.random().toString(36).slice(2, 10)}`, parent, usedAt: null, accessUntil: now() + 3600_000 };
    tokens.set(t.id, t);
    active.set(session, t.id);
    return t;
  };
  const cookie = (t: Token) => `base64-${Buffer.from(JSON.stringify({ access_token: `a-${t.id}`, refresh_token: t.id, expires_at: Math.floor(t.accessUntil / 1000), user: { email: opts.email ?? "persona@empresa.co" } })).toString("base64url")}`;
  /** Lo que hace la librería en un navegador o en ripor.co. null: la sesión se cerró. */
  function refresh(id: string): Token | null {
    const t = tokens.get(id);
    if (!t || closed.has(t.session)) return null;
    const current = tokens.get(active.get(t.session)!)!;
    if (t.usedAt === null && current.id === t.id) {
      t.usedAt = now();
      stats.refreshes++;
      return issue(t.session, t.id);
    }
    stats.reuses++;
    if (now() - (t.usedAt ?? 0) < reuseMs || current.parent === t.id) return current;
    closed.add(t.session);
    return null;
  }
  const read = (value: string) => JSON.parse(Buffer.from(decodeURIComponent(value).replace(/^base64-/, ""), "base64url").toString("utf8")) as { refresh_token: string; expires_at: number };
  /** Una visita a ripor.co con esa cookie: renueva si hace falta. */
  function visit(value: string): { ok: boolean; cookie?: string } {
    let data: ReturnType<typeof read>;
    try {
      data = read(value);
    } catch {
      return { ok: false };
    }
    const t = tokens.get(data.refresh_token);
    if (!t) return { ok: false };
    if (data.expires_at * 1000 - now() >= 90_000) return { ok: !closed.has(t.session) };
    const next = refresh(data.refresh_token);
    return next ? { ok: true, cookie: cookie(next) } : { ok: false };
  }
  let n2 = 0;
  return {
    stats,
    signIn: () => cookie(issue(++n2, null)),
    visit,
    closedSessions: () => closed.size,
    /** Cierra la sesión de un token, como si la persona la hubiera cerrado en todas partes. */
    kill: (refreshToken: string) => void closed.add(tokens.get(refreshToken)!.session),
    /** `fetch` hacia ripor.co. `lose`: la respuesta se pierde después de renovar; `flaky`: Supabase falla y Ripor borra la cookie. */
    ripor(fault: { lose?: number; flaky?: number } = {}): typeof fetch {
      return (async (_url: unknown, init?: { headers?: Record<string, string> }) => {
        await new Promise((r) => setTimeout(r, 5));
        const value = new RegExp(`${AUTH_COOKIE}=([^;]+)`).exec(init?.headers?.cookie ?? "")?.[1] ?? "";
        if (fault.flaky && fault.flaky-- > 0) return new Response(null, { status: 303, headers: { location: "/login", "set-cookie": `${AUTH_COOKIE}=; Max-Age=0; Path=/` } });
        const v = visit(value);
        if (fault.lose && fault.lose-- > 0) throw new TypeError("fetch failed");
        if (!v.ok) return new Response(null, { status: 303, headers: { location: "/login", "set-cookie": `${AUTH_COOKIE}=; Max-Age=0; Path=/` } });
        return new Response(JSON.stringify({ type: "data", nodes: [null, { type: "data", data: [{ a: 1 }, 2] }] }), { status: 200, headers: v.cookie ? { "set-cookie": `${AUTH_COOKIE}=${v.cookie}; Path=/` } : {} });
      }) as typeof fetch;
    },
  };
}
