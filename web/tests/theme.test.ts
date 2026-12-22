/** El tema que elige la persona: se guarda, cambia el atributo, se aplica antes del primer pintado y «LinkTIC» se lee bien (AA). */
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { THEMES, THEME_KEY, currentTheme, setTheme } from "../client/src/ui/theme.js";

const read = (p: string) => readFileSync(new URL(`../client/${p}`, import.meta.url), "utf8");

function fakeBrowser(saved: Record<string, string> = {}) {
  const attrs = new Map([["data-theme", "linky"]]);
  const meta = new Map([["content", "#202025"]]);
  const document = {
    documentElement: { getAttribute: (k: string) => attrs.get(k) ?? null, setAttribute: (k: string, v: string) => void attrs.set(k, v) },
    querySelector: () => ({ setAttribute: (k: string, v: string) => void meta.set(k, v) }),
  };
  const localStorage = { getItem: (k: string) => saved[k] ?? null, setItem: (k: string, v: string) => void (saved[k] = v) };
  return { document, localStorage, attrs, meta, saved };
}

/** El arranque (public/theme.js) tal como lo ejecuta el navegador. */
const boot = (b: ReturnType<typeof fakeBrowser>) => runInNewContext(read("public/theme.js"), { document: b.document, localStorage: b.localStorage });

afterEach(() => vi.unstubAllGlobals());

describe("tema de la interfaz", () => {
  it("elegirlo cambia el atributo al instante y queda para la próxima vez", () => {
    const b = fakeBrowser();
    vi.stubGlobal("document", b.document);
    vi.stubGlobal("localStorage", b.localStorage);
    expect(currentTheme()).toBe("linky");
    setTheme("linktic");
    expect([currentTheme(), b.saved[THEME_KEY], b.meta.get("content")]).toEqual(["linktic", "linktic", "#001d33"]);

    const reopened = fakeBrowser(b.saved);
    boot(reopened);
    expect([reopened.attrs.get("data-theme"), reopened.meta.get("content")]).toEqual(["linktic", THEMES[1].color]);

    setTheme("linky");
    const back = fakeBrowser(b.saved);
    boot(back);
    expect(back.attrs.get("data-theme")).toBe("linky");
  });

  it("se aplica antes del primer pintado con un archivo propio (la CSP no permite scripts en línea)", () => {
    const html = read("index.html");
    expect(html.indexOf('src="/theme.js"')).toBeGreaterThan(0);
    expect(html.indexOf('src="/theme.js"')).toBeLessThan(html.indexOf("<body"));
  });

  it("LinkTIC cumple AA en el texto, los botones de acento y los enlaces", () => {
    const css = read("src/styles/themes.css");
    const token = (name: string) => new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(css)![1];
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
    const surfaces = ["bg-0", "bg-1", "bg-2", "bg-3", "bg-4", "sidebar-bg", "panel-bg", "panel-head-bg", "panel-card", "panel-field"];
    const texts = ["text-1", "text-2", "text-3", "text-4", "accent", "ok", "warn", "danger"];
    const low = surfaces.flatMap((s) => texts.map((t) => ({ par: `${t} sobre ${s}`, contraste: ratio(token(t), token(s)) }))).filter((p) => p.contraste < 4.5);
    expect(low).toEqual([]);
    for (const accent of ["accent", "accent-hover"]) expect(ratio(token("accent-ink"), token(accent))).toBeGreaterThanOrEqual(4.5);
    for (let i = 0; i < 6; i++) expect(ratio(token("text-1"), token(`avatar-${i}`))).toBeGreaterThanOrEqual(4.5);
  });
});
