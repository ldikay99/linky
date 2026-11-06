/**
 * Evidencia fotográfica: captura de la PÁGINA donde se ve el trabajo (el commit, el PR aprobado, la Task…),
 * no del código ni de un gráfico. Usa el perfil de navegador compartido de Linky en headless y, si existe,
 * la sesión web de Azure guardada en el llavero. Guarda en ~/.linky/evidence/<fecha>/.
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { loadAzureWebSession } from "../azure/webSession.js";
import { openSharedBrowser, safeBrowserError } from "../browser/shared.js";
import { resolveRiporSecretStore } from "../ripor/http/session.js";
import { linkyDataDir } from "../security/paths.js";

export function evidenceFileName(url: string, name?: string): string {
  const base =
    name ??
    (() => {
      const u = new URL(url);
      const parts = u.pathname.split("/").filter(Boolean);
      const commit = parts.indexOf("commit");
      if (commit >= 0 && parts[commit + 1]) return `commit-${parts[commit + 1].slice(0, 8)}`;
      const pr = parts.indexOf("pullrequest");
      if (pr >= 0 && parts[pr + 1]) return `pr-${parts[pr + 1]}`;
      return parts.slice(-2).join("-") || u.hostname;
    })();
  return `${base.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "evidencia"}.png`;
}

/** ¿La página quedó en un login en vez del contenido? */
export function looksLikeLogin(finalUrl: string): boolean {
  const host = new URL(finalUrl).hostname;
  return /login\.microsoftonline\.com|login\.live\.com|accounts\.google\.com|app\.vssps\.visualstudio\.com/i.test(host) || /_signin|signin/i.test(finalUrl);
}

/**
 * Login visible (una vez) en el perfil compartido para el sitio de la evidencia: abre la página y se cierra sola
 * cuando la página carga sin pedir sesión. Después las capturas van en headless.
 */
export async function loginForEvidence(opts: { url: string; dataDir?: string; channel?: string }): Promise<{ ok: true; finalUrl: string }> {
  const { waitForLogin } = await import("../browser/launch.js");
  const target = new URL(opts.url);
  const context = await openSharedBrowser({ headless: false, dataDir: opts.dataDir, channel: opts.channel });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(opts.url, { waitUntil: "domcontentloaded" }).catch(() => undefined);
    process.stderr.write("Inicia sesión en la ventana si te lo pide. Se cerrará sola cuando la página cargue.\n");
    const finalUrl = await waitForLogin(
      () => context.pages().length > 0,
      async () => {
        const now = page.url();
        return new URL(now).hostname === target.hostname && !looksLikeLogin(now) ? now : undefined;
      },
    );
    return { ok: true, finalUrl };
  } finally {
    await context.close().catch(() => undefined);
  }
}

export async function capturePage(opts: {
  url: string;
  dateYmd: string;
  name?: string;
  dataDir?: string;
  width?: number;
  height?: number;
}): Promise<{ file: string; finalUrl: string; title: string }> {
  const u = new URL(opts.url);
  if (u.protocol !== "https:") throw new Error("Solo páginas https.");
  const dir = path.join(linkyDataDir(opts.dataDir), "evidence", opts.dateYmd);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, evidenceFileName(opts.url, opts.name));

  const context = await openSharedBrowser({ headless: true, dataDir: opts.dataDir });
  try {
    if (u.hostname === "dev.azure.com") {
      const org = `https://dev.azure.com/${u.pathname.split("/").filter(Boolean)[0]}`;
      const web = await loadAzureWebSession(await resolveRiporSecretStore(), org).catch(() => null);
      if (web?.cookies.length) {
        await context.addCookies(web.cookies.map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: "/", secure: true })));
      }
    }
    const page = context.pages()[0] ?? (await context.newPage());
    await page.setViewportSize({ width: opts.width ?? 1600, height: opts.height ?? 1000 });
    await page.goto(opts.url, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => undefined);
    await page.waitForTimeout(1500); // la UI de Azure termina de pintar tras la red
    const finalUrl = page.url();
    if (looksLikeLogin(finalUrl)) {
      throw new Error(
        "La página pidió iniciar sesión. Ejecuta una vez `npm run linky -- evidence login --url \"<la misma página>\"` y repite.",
      );
    }
    await page.screenshot({ path: file, fullPage: false });
    return { file, finalUrl, title: await page.title() };
  } catch (e) {
    throw safeBrowserError(e, "Captura de evidencia");
  } finally {
    await context.close().catch(() => undefined);
  }
}
