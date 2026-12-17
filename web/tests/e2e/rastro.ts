/**
 * Con LINKY_E2E_ARTIFACTS=<carpeta>, cada navegador de las pruebas de interfaz graba su rastro (pasos, capturas, consola y red) y,
 * si la prueba falla, queda en esa carpeta: se abre con `npx playwright show-trace <archivo>`. Si pasa, se borra. En GitHub se
 * sube como artefacto de la corrida (.github/workflows/ci.yml).
 */
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect } from "vitest";
import type { BrowserContext } from "playwright-core";

const DIR = process.env.LINKY_E2E_ARTIFACTS?.trim();

if (DIR) {
  const pw = await import("playwright-core").catch(() => null);
  /** Rastros de la prueba en curso, ya cerrados, y los contextos que siguen abiertos. */
  const saved: string[] = [];
  const open = new Set<BrowserContext>();
  let n = 0;
  const file = () => path.join(tmpdir(), `linky-rastro-${process.pid}-${++n}.zip`);
  const stop = async (c: BrowserContext) => {
    if (!open.delete(c)) return;
    const f = file();
    await c.tracing.stop({ path: f }).then(() => saved.push(f), () => undefined);
  };
  const launch = pw?.chromium.launch.bind(pw.chromium);
  if (pw && launch) {
    pw.chromium.launch = (async (...args: Parameters<typeof launch>) => {
      const browser = await launch(...args);
      const create = browser.newContext.bind(browser);
      browser.newContext = (async (...o: Parameters<typeof create>) => {
        const c = await create(...o);
        await c.tracing.start({ screenshots: true, snapshots: true, title: expect.getState().currentTestName });
        open.add(c);
        const close = c.close.bind(c);
        c.close = (async (...x: Parameters<typeof close>) => {
          await stop(c);
          return close(...x);
        }) as typeof c.close;
        return c;
      }) as typeof browser.newContext;
      return browser;
    }) as typeof pw.chromium.launch;
  }

  afterEach(async (ctx) => {
    // Lo que la prueba no cerró se guarda hasta aquí y sigue grabando para la siguiente.
    for (const c of [...open]) {
      await stop(c);
      await c.tracing.start({ screenshots: true, snapshots: true }).then(() => open.add(c), () => undefined);
    }
    const files = saved.splice(0);
    if (ctx.task.result?.state !== "fail") return files.forEach((f) => rmSync(f, { force: true }));
    mkdirSync(DIR, { recursive: true });
    const name = `${path.basename(ctx.task.file?.name ?? "prueba", ".test.ts")}--${ctx.task.name}`.replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 120);
    files.forEach((f, i) => renameSync(f, path.join(DIR, `${name}${files.length > 1 ? `-${i + 1}` : ""}.zip`)));
  });
}
