/**
 * Un espacio de Google Chat con la sesión del navegador de una cuenta (la «cuenta del área»): leer sus mensajes con su hilo,
 * su autor y a quién mencionan, y escribir un mensaje nuevo o una respuesta en un hilo, con menciones de verdad. Sin proyecto
 * de Google Cloud ni aplicación de Chat: es la misma página que usa una persona, en un perfil propio y sin ventana.
 *
 * La página de Chat cambia: cada dato se busca con varios selectores, y lo que no se encuentra queda vacío en vez de
 * inventarse. `SPACE_READER` corre dentro de la página y solo lee el DOM (se prueba con una página de ejemplo); lo demás
 * es la navegación.
 */
import type { BrowserContext, Frame, Page } from "playwright-core";
import { openSharedBrowser } from "../browser/shared.js";
import { googleAccount, hasGoogleSession, isConversationUrl } from "./browser.js";

export type SpacePerson = { nombre: string; correo?: string };
/** Un mensaje del espacio. `hilo`: el del mensaje que lo abrió; `respuesta`: no es el primero de su hilo. */
export type SpaceMessage = { id: string; hilo: string; autor: SpacePerson; texto: string; menciones: SpacePerson[]; respuesta: boolean };
export type SpaceSend = { estado: "enviado" | "no_enviado" | "incierto"; motivo?: string };

/**
 * Lee los mensajes que la página muestra. Es JavaScript plano que corre en la página (así no le llega nada que agregue el
 * compilador): recibe la raíz y devuelve datos planos. Un mensaje: `[data-message-id]`; su hilo: el `[data-topic-id]` que lo
 * contiene; su autor: el `[data-member-id]` (nombre en `data-name` o su texto; correo en `data-hovercard-id` si lo trae) del
 * mensaje o, en mensajes seguidos de la misma persona, del anterior; el texto: `[jsname="bgckF"]`; las menciones:
 * `[data-user-mention-id]` o `[data-member-id]` dentro del texto.
 */
export const SPACE_READER = `(root) => {
  const person = (el) => {
    if (!el) return null;
    const nombre = (el.getAttribute("data-name") || el.innerText || el.textContent || "").replace(/^@/, "").trim();
    const raw = el.getAttribute("data-hovercard-id") || el.getAttribute("data-user-email") || "";
    const correo = /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(raw) ? raw.toLowerCase() : undefined;
    return nombre ? (correo ? { nombre, correo } : { nombre }) : null;
  };
  const out = [];
  const seen = new Map();
  let last = null;
  for (const m of Array.from(root.querySelectorAll("[data-message-id]"))) {
    const id = m.getAttribute("data-message-id") || "";
    if (!id || out.some((x) => x.id === id)) continue;
    const topicEl = m.closest("[data-topic-id]");
    const hilo = (topicEl && topicEl.getAttribute("data-topic-id")) || id;
    const body = m.querySelector('[jsname="bgckF"]') || m.querySelector("[dir]");
    const author = Array.from(m.querySelectorAll("[data-member-id]")).find((x) => !body || !body.contains(x)) || null;
    const autor = person(author) || last;
    if (!autor) continue;
    last = autor;
    const texto = ((body && (body.innerText || body.textContent)) || "").trim();
    const menciones = body ? Array.from(body.querySelectorAll("[data-user-mention-id], [data-member-id]")).map(person).filter(Boolean) : [];
    const n = seen.get(hilo) || 0;
    seen.set(hilo, n + 1);
    out.push({ id, hilo, autor, texto, menciones, respuesta: n > 0 });
  }
  return out;
}`;
const readSpace = (frame: Frame): Promise<SpaceMessage[]> => frame.evaluate(`(${SPACE_READER})(document)`) as Promise<SpaceMessage[]>;

const COMPOSER = 'div[contenteditable="true"][role="textbox"], div[contenteditable="true"][aria-label]';
const REPLY_BUTTON = '[aria-label*="Responder" i], [aria-label*="Reply" i], [data-tooltip*="Responder" i]';

/** El marco donde vive la conversación (Chat puede ir dentro de Gmail). */
async function chatFrame(page: Page, timeoutMs: number): Promise<Frame> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const f of page.frames()) if (await f.locator("[data-message-id], " + COMPOSER).first().isVisible().catch(() => false)) return f;
    await page.waitForTimeout(500);
  }
  throw new Error("No se encontró el espacio de Google Chat: la sesión de la cuenta del área venció o ya no está en el espacio.");
}

async function withSpace<T>(url: string, dataDir: string, fn: (ctx: { page: Page; frame: Frame; context: BrowserContext }) => Promise<T>): Promise<T> {
  if (!isConversationUrl(url)) throw new Error("No es un espacio de Google Chat.");
  const context = await openSharedBrowser({ headless: true, dataDir });
  try {
    if (!(await hasGoogleSession(context))) throw new Error("La cuenta del área no tiene sesión de Google: vuelve a conectarla en Conectores › Google Chat.");
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(url, { waitUntil: "domcontentloaded" });
    const frame = await chatFrame(page, 45_000);
    await page.waitForTimeout(1500); // el historial termina de cargar
    return await fn({ page, frame, context });
  } finally {
    await context.close().catch(() => undefined);
  }
}

/** Escribe el texto; cada «@Nombre» de `menciones` se elige de la lista que abre Chat, para que sea una mención de verdad. */
async function typeWithMentions(page: Page, frame: Frame, text: string, mentions: string[]) {
  const names = [...new Set(mentions.filter(Boolean))].sort((a, b) => b.length - a.length);
  const parts = names.length ? text.split(new RegExp(`(@(?:${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")}))`, "g")) : [text];
  for (const part of parts) {
    const name = part.startsWith("@") ? names.find((n) => part === `@${n}`) : undefined;
    if (name) {
      await page.keyboard.insertText(`@${name}`);
      const option = frame.locator('[role="option"]').filter({ hasText: name }).first();
      if (await option.isVisible({ timeout: 4_000 }).catch(() => false)) await option.click();
      else await page.keyboard.insertText(" ");
      continue;
    }
    const lines = part.split("\n");
    for (const [i, line] of lines.entries()) {
      if (line) await page.keyboard.insertText(line);
      if (i < lines.length - 1) await page.keyboard.press("Shift+Enter");
    }
  }
}

export function spaceBrowser(dataDir: string) {
  return {
    /** La cuenta con sesión y cuántos mensajes se alcanzan a ver (para probar la conexión). */
    async probe(url: string): Promise<{ cuenta: string | null; mensajes: number }> {
      return withSpace(url, dataDir, async ({ frame, context }) => ({ cuenta: (await googleAccount(context)) ?? null, mensajes: (await readSpace(frame)).length }));
    },
    async read(url: string, limit = 60): Promise<SpaceMessage[]> {
      return withSpace(url, dataDir, async ({ frame }) => (await readSpace(frame)).slice(-limit));
    },
    /**
     * Un mensaje nuevo o, con `hilo`, una respuesta en ese hilo. Confirma que el texto aparece; si no se ve, queda incierto
     * (no se repite a ciegas).
     */
    async send(url: string, m: { texto: string; hilo?: string; menciones?: string[] }): Promise<SpaceSend> {
      return withSpace(url, dataDir, async ({ page, frame }) => {
        const probe = m.texto.split("\n").find((l) => l.trim().length > 8)?.trim().slice(0, 60) ?? m.texto.trim().slice(0, 60);
        const count = async () => (await readSpace(frame)).filter((x) => x.texto.includes(probe.replace(/^@\S+\s*/, "")) && (!m.hilo || x.hilo === m.hilo)).length;
        const before = await count();
        let box = frame.locator(COMPOSER).last();
        if (m.hilo) {
          const topic = frame.locator(`[data-topic-id="${m.hilo.replace(/"/g, "")}"]`).first();
          if (!(await topic.isVisible().catch(() => false))) return { estado: "no_enviado", motivo: "Ese hilo ya no se ve en el espacio." };
          await topic.hover().catch(() => undefined);
          const reply = topic.locator(REPLY_BUTTON).first();
          if (!(await reply.isVisible().catch(() => false))) return { estado: "no_enviado", motivo: "No se encontró cómo responder en ese hilo." };
          await reply.click();
          await page.waitForTimeout(800);
          box = frame.locator(COMPOSER).last();
        }
        await box.click();
        await typeWithMentions(page, frame, m.texto, m.menciones ?? []);
        await page.keyboard.press("Enter");
        const deadline = Date.now() + 20_000;
        while (Date.now() < deadline) {
          await page.waitForTimeout(1000);
          if ((await count()) > before) return { estado: "enviado" };
        }
        return { estado: "incierto", motivo: "No se vio el mensaje en el espacio después de enviarlo." };
      });
    },
  };
}

/** Los números de HU o Task que cita un mensaje («#1234» o «Task 1234»), sin repetir. */
export function citedItems(text: string): number[] {
  const out = new Set<number>();
  for (const m of text.matchAll(/(?:#|\b(?:task|tarea|hu|historia)\s*#?\s*)(\d{3,9})\b/gi)) out.add(Number(m[1]));
  return [...out].slice(0, 20);
}
