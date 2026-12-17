/** Los colores y la letra del archivo de la persona: lo nuevo que se agrega los usa para verse como lo demás. */
import type { Package } from "./package.ts";

export type HostLook = { accents: string[]; dark?: string; font?: string };

export function hostLook(pkg: Package, kind: "docx" | "xlsx" | "pptx"): HostLook {
  const part = kind === "docx" ? "word/theme/theme1.xml" : kind === "xlsx" ? "xl/theme/theme1.xml" : "ppt/theme/theme1.xml";
  if (!pkg.has(part)) return { accents: [] };
  const e = pkg.commit(part);
  const color = (tag: string) => {
    const n = e.find(tag);
    return n?.all("a:srgbClr")[0]?.attr("val")?.toUpperCase() ?? n?.all("a:sysClr")[0]?.attr("lastClr")?.toUpperCase();
  };
  const accents = [1, 2, 3, 4, 5, 6].flatMap((n) => color(`a:accent${n}`) ?? []).filter((c) => /^[0-9A-F]{6}$/.test(c));
  const font = e.find("a:minorFont")?.all("a:latin")[0]?.attr("typeface");
  return { accents, ...(color("a:dk2") ? { dark: color("a:dk2") } : {}), ...(font && !font.startsWith("+") ? { font } : {}) };
}
