/**
 * La sesión de Ripor contra un doble de Supabase con su rotación de tokens: por qué Linky no comparte sesión con el navegador,
 * que renovar va de a uno entre procesos, que el token nuevo se guarda antes de usarlo y que una falla no lo quema. Sin red.
 */
import { describe, expect, it } from "vitest";
import { RiporSessionExpiredError, loadRiporSession, openRiporHttp, saveRiporSession, describeRiporSession } from "../agent/lib/ripor/http/index.js";
import type { RiporProfile } from "../agent/lib/ripor/types.js";
import { createFakeSecretStore, type SecretStore } from "../agent/lib/security/secretStore.js";
import { AUTH_COOKIE, fakeSupabase } from "./support/supabase.js";
import { tempDir } from "./support/tempDir.js";

const profile = {} as RiporProfile;
const HOUR = 3600_000;

async function setup(opts: Parameters<typeof fakeSupabase>[0] = {}) {
  let skew = 0;
  const auth = fakeSupabase({ now: () => Date.now() + skew, ...opts });
  const store: SecretStore = createFakeSecretStore();
  const dataDir = await tempDir("linky-ripor-sesion-");
  const save = (cookie: string) => saveRiporSession({ cookies: { [AUTH_COOKIE]: cookie }, savedAt: new Date().toISOString(), source: "paste" }, store);
  const saved = async () => (await loadRiporSession(store))!.cookies[AUTH_COOKIE];
  return { auth, store, dataDir, save, saved, pass: (ms: number) => void (skew += ms) };
}
/** Una cookie igual, pero con el token de acceso ya vencido: lo que queda guardado tras unas horas sin uso. */
const aged = (cookie: string) => {
  const j = JSON.parse(Buffer.from(cookie.slice(7), "base64url").toString("utf8")) as { expires_at: number };
  return `base64-${Buffer.from(JSON.stringify({ ...j, expires_at: Math.floor(Date.now() / 1000) - 10 })).toString("base64url")}`;
};

describe("rotación de tokens de Supabase", () => {
  it("una sesión compartida entre el navegador y Linky se cierra para los dos; con una propia, ninguna se afecta", async () => {
    const { auth, pass } = await setup();
    let browser = auth.signIn();
    let linky = browser; // la misma, copiada
    for (let i = 0; i < 2; i++) {
      pass(2 * HOUR);
      const v = auth.visit(browser);
      browser = v.cookie ?? browser;
    }
    expect(auth.visit(linky).ok).toBe(false); // Linky usa un token viejo…
    pass(2 * HOUR);
    expect(auth.visit(browser).ok).toBe(false); // …y también se cae la del navegador
    expect(auth.closedSessions()).toBe(1);

    browser = auth.signIn();
    linky = auth.signIn();
    for (let i = 0; i < 40; i++) {
      pass(24 * HOUR);
      browser = auth.visit(browser).cookie!;
      linky = auth.visit(linky).cookie!;
    }
    expect([auth.visit(browser).ok, auth.visit(linky).ok, auth.closedSessions()]).toEqual([true, true, 1]);
  });

  it("varios procesos a la vez con la sesión vencida: una sola renovación y todos siguen", async () => {
    const { auth, store, dataDir, save, saved } = await setup({ reuseMs: 0 }); // sin los 10 segundos de gracia
    await save(aged(auth.signIn()));
    const before = await saved();
    const doors = await Promise.all(Array.from({ length: 8 }, () => openRiporHttp(profile, { store, dataDir, fetchImpl: auth.ripor() })));
    await Promise.all(doors.map((d) => d.client.getPageData()));
    expect(auth.stats).toEqual({ refreshes: 1, reuses: 0 });
    expect(await saved()).not.toBe(before);
    expect(describeRiporSession(await loadRiporSession(store)).accessTokenExpired).toBe(false);
    // Con el de acceso vigente no hay turnos ni renovación.
    await Promise.all(doors.map((d) => d.client.getPageData()));
    expect(auth.stats.refreshes).toBe(1);
  });

  it("si la respuesta se pierde después de renovar, el siguiente intento recupera la sesión", async () => {
    const { auth, store, dataDir, save } = await setup({ reuseMs: 0 });
    await save(aged(auth.signIn()));
    const h = await openRiporHttp(profile, { store, dataDir, fetchImpl: auth.ripor({ lose: 1 }) });
    await expect(h.client.getPageData()).rejects.toThrow(/fetch failed/);
    await h.client.getPageData(); // el guardado es el padre del vigente: Supabase lo acepta
    expect(auth.closedSessions()).toBe(0);
    await (await openRiporHttp(profile, { store, dataDir, fetchImpl: auth.ripor() })).client.getPageData();
  });

  it("una falla de un momento que borra las cookies no borra la sesión guardada", async () => {
    const { auth, store, dataDir, save, saved } = await setup();
    const cookie = aged(auth.signIn());
    await save(cookie);
    const h = await openRiporHttp(profile, { store, dataDir, fetchImpl: auth.ripor({ flaky: 1 }) });
    await expect(h.client.getPageData()).rejects.toThrow(RiporSessionExpiredError);
    expect(await saved()).toBe(cookie);
    await (await openRiporHttp(profile, { store, dataDir, fetchImpl: auth.ripor() })).client.getPageData();
    expect(await saved()).not.toBe(cookie);
  });

  it("si la persona conecta otra sesión o la desconecta mientras tanto, lo viejo no la reemplaza", async () => {
    const { auth, store, dataDir, save, saved } = await setup();
    await save(aged(auth.signIn()));
    const h = await openRiporHttp(profile, { store, dataDir, fetchImpl: auth.ripor() });
    const fresh = auth.signIn();
    await new Promise((r) => setTimeout(r, 5));
    await save(fresh);
    await h.client.getPageData();
    expect(await saved()).toBe(fresh);
    for (const k of ["session.meta"]) await store.delete!("linky-ripor", k);
    await h.client.getPageData();
    expect(await loadRiporSession(store)).toBeNull();
  });
});
