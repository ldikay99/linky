/** Ecuaciones de Office (OMML) como MathML, que el navegador dibuja solo. Lo que no se reconoce sale como su texto. */
import type { VElem, VNode } from "../../../shared/fileView.ts";
import { kid, kids, textOf, type El } from "./dom.ts";

const el = (tag: string, ...c: VNode[]): VElem => [tag, -1, 0, ...c];
const row = (c: VNode[]): VNode => (c.length === 1 ? c[0] : el("mrow", ...c));
const part = (e: El | null): VNode => row(kids(e).flatMap(node));

function words(s: string): VNode[] {
  return (s.match(/\d+(?:[.,]\d+)*|\p{L}+|\s+|[^\s]/gu) ?? []).map((t) => (/^\d/.test(t) ? el("mn", t) : /^\p{L}/u.test(t) ? el("mi", t) : el("mo", t)));
}

function node(e: El): VNode[] {
  const c = (n: string) => part(kid(e, n));
  const prop = (pr: string, n: string) => kid(e, pr, n)?.a["m:val"];
  switch (e.n) {
    case "m:r":
      return words(textOf(kid(e, "m:t")));
    case "m:f":
      return [el("mfrac", c("m:num"), c("m:den"))];
    case "m:sSup":
      return [el("msup", c("m:e"), c("m:sup"))];
    case "m:sSub":
      return [el("msub", c("m:e"), c("m:sub"))];
    case "m:sSubSup":
      return [el("msubsup", c("m:e"), c("m:sub"), c("m:sup"))];
    case "m:rad":
      return [kids(kid(e, "m:deg")).length ? el("mroot", c("m:e"), c("m:deg")) : el("msqrt", c("m:e"))];
    case "m:nary":
      return [el(prop("m:naryPr", "m:limLoc") === "subSup" ? "msubsup" : "munderover", el("mo", prop("m:naryPr", "m:chr") ?? "∫"), c("m:sub"), c("m:sup")), c("m:e")];
    case "m:d": {
      const parts = kids(e).filter((k) => k.n === "m:e");
      const sep = prop("m:dPr", "m:sepChr") ?? "|";
      return [el("mrow", el("mo", prop("m:dPr", "m:begChr") ?? "("), ...parts.flatMap((p, i) => [...(i ? [el("mo", sep)] : []), part(p)]), el("mo", prop("m:dPr", "m:endChr") ?? ")"))];
    }
    case "m:func":
      return [c("m:fName"), el("mo", "⁡"), c("m:e")];
    case "m:acc":
      return [el("mover", c("m:e"), el("mo", prop("m:accPr", "m:chr") ?? "̂"))];
    case "m:bar":
      return [el("mover", c("m:e"), el("mo", "¯"))];
    case "m:limLow":
      return [el("munder", c("m:e"), c("m:lim"))];
    case "m:limUpp":
      return [el("mover", c("m:e"), c("m:lim"))];
    case "m:m":
      return [el("mtable", ...kids(e).filter((k) => k.n === "m:mr").map((r) => el("mtr", ...kids(r).map((x) => el("mtd", part(x))))))];
    case "m:eqArr":
      return [el("mtable", ...kids(e).filter((k) => k.n === "m:e").map((x) => el("mtr", el("mtd", part(x)))))];
    default:
      return /Pr$/.test(e.n) ? [] : kids(e).flatMap(node);
  }
}

export const mathNode = (m: El, display: boolean): VNode => ["math", -1, display ? { display: "block" } : 0, ...kids(m).flatMap(node)];
