/**
 * Con LINKY_E2E_ARTIFACTS=<carpeta>, cada navegador de las pruebas de interfaz graba su rastro (pasos con la página en cada uno,
 * consola y red) y, si la prueba falla, queda en esa carpeta con una captura de cada pestaña tal como quedó: el rastro se abre
 * con `npx playwright show-trace <archivo>`. Si pasa, se borra. Sin video continuo: no le quita tiempo a lo que se prueba. En
 * GitHub se sube como artefacto de la corrida (.github/workflows/ci.yml).
 */
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect } from "vitest";
import type { BrowserContext } from "playwright-core";

const DIR = process.env.LINKY_E2E_ARTIFACTS?.trim();

if (DIR) {
  const pw = await import("playwright-core").catch(() => null);
  /** Lo grabado en la prueba en curso (rastros y capturas) y los contextos que siguen abiertos. */
  const saved: string[] = [];
  const open = new Set<BrowserContext>();
  let n = 0;
  const file = (ext: string) => path.join(tmpdir(), `linky-rastro-${process.pid}-${++n}.${ext}`);
  /** Al cerrar: cómo quedó cada pestaña y el rastro hasta ahí. Se guardan solo si la prueba falla. */
  const stop = async (c: BrowserContext) => {
    if (!open.delete(c)) return;
    for (const p of c.pages()) {
      const f = file("png");
      await p.screenshot({ path: f, timeout: 5_000 }).then(() => saved.push(f), () => undefined);
    }
    const f = file("zip");
    await c.tracing.stop({ path: f }).then(() => saved.push(f), () => undefined);
  };
  const launch = pw?.chromium.launch.bind(pw.chromium);
  if (pw && launch) {
    pw.chromium.launch = (async (...args: Parameters<typeof launch>) => {
      const browser = await launch(...args);
      const create = browser.newContext.bind(browser);
      browser.newContext = (async (...o: Parameters<typeof create>) => {
        const c = await create(...o);
        await c.tracing.start({ snapshots: true, title: expect.getState().currentTestName });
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

  const name = (t: { name: string; file?: { name: string } }) => `${path.basename(t.file?.name ?? "prueba", ".test.ts")}--${t.name}`.replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 110);

  afterEach(async (ctx) => {
    // Lo que la prueba no cerró se guarda hasta aquí y sigue grabando para la siguiente.
    for (const c of [...open]) {
      await stop(c);
      await c.tracing.start({ snapshots: true }).then(() => open.add(c), () => undefined);
    }
    const files = saved.splice(0);
    if (ctx.task.result?.state !== "fail") return files.forEach((f) => rmSync(f, { force: true }));
    mkdirSync(DIR, { recursive: true });
    // Copiar y borrar: la carpeta temporal y la de los rastros pueden estar en discos distintos (Windows en GitHub).
    files.forEach((f, i) => {
      copyFileSync(f, path.join(DIR, `${name(ctx.task)}-${i + 1}${path.extname(f)}`));
      rmSync(f, { force: true });
    });
  });
}
