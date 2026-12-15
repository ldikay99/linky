/**
 * Google Chat vía navegador (Google no ofrece API de usuario sin proyecto Cloud/OAuth propio).
 * Usa el perfil compartido de Linky: login visible una vez; después todo headless.
 */
import { rememberGoogleSession } from "../browser/googleState.js";
import { contextDataDir, openSharedBrowser, safeBrowserError } from "../browser/shared.js";

export const GOOGLE_SIGNIN_TO_CHAT =
  "https://accounts.google.com/ServiceLogin?continue=" + encodeURIComponent("https://mail.google.com/chat/u/0/");

/** URL de una conversación (espacio o DM) en Chat standalone, Chat en Gmail o Gmail con Chat integrado. */
export function isConversationUrl(url: string): boolean {
  return (
    /^https:\/\/chat\.google\.com\/(?:u\/\d+\/)?(?:app\/)?(?:chat|room|dm)\/[\w-]+/.test(url) ||
    /^https:\/\/mail\.google\.com\/(?:chat|mail)\/u\/\d+\/[^#]*#chat\/(?:space|dm)\/[\w-]+/.test(url)
  );
}

/** ¿Hay sesión de Google en el perfil? (cookies de cuenta en .google.com). Anota lo que vio para el diagnóstico rápido. */
export async function hasGoogleSession(context: import("playwright-core").BrowserContext): Promise<boolean> {
  const cookies = await context.cookies("https://accounts.google.com");
  const ok = cookies.some((c) => c.name === "SID" || c.name === "__Secure-1PSID");
  const owner = contextDataDir.get(context);
  if (owner) await rememberGoogleSession(ok, owner.dataDir);
  return ok;
}

/**
 * Login + elección del chat: la persona inicia sesión, abre el chat donde reporta y cierra la ventana.
 * Devuelve la última conversación abierta (y las URLs vistas, sin parámetros, para diagnóstico).
 */
export async function loginAndPickChat(opts?: { dataDir?: string; channel?: string; log?: (m: string) => void }) {
  const log = opts?.log ?? ((m: string) => process.stderr.write(`${m}\n`));
  const context = await openSharedBrowser({ headless: false, dataDir: opts?.dataDir, channel: opts?.channel });
  const closed = new Promise<void>((resolve) => context.on("close", () => resolve()));
  let lastConversation: { url: string; title: string } | undefined;
  const seen = new Set<string>();
  const track = async () => {
    for (const p of context.pages()) {
      const url = p.url();
      seen.add(url.split("?")[0]);
      if (isConversationUrl(url)) lastConversation = { url, title: await p.title().catch(() => "") };
    }
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    const signedIn = await hasGoogleSession(context);
    await page.goto(signedIn ? "https://mail.google.com/chat/u/0/" : GOOGLE_SIGNIN_TO_CHAT);
    log(
      (signedIn ? "Sesión de Google detectada. " : "Inicia sesión en Google. ") +
        "Abre el chat donde se reporta el día y CIERRA la ventana cuando estés dentro de él.",
    );
    timer = setInterval(() => void track(), 1000);
    deadline = setTimeout(() => void context.close().catch(() => undefined), 15 * 60_000);
    await closed;
  } catch (e) {
    throw safeBrowserError(e, "Google Chat");
  } finally {
    clearInterval(timer);
    clearTimeout(deadline);
    // Si algo falló antes de que la persona cerrara la ventana, se cierra aquí (sin navegadores huérfanos).
    await context.close().catch(() => undefined);
  }
  return { conversation: lastConversation, visited: [...seen].filter((u) => /google\.com/.test(u)).slice(-8) };
}
