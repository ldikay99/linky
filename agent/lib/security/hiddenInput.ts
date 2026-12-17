import { createInterface } from "node:readline";
import { stdin as input, stdout as output, stderr } from "node:process";

/**
 * Lee un secreto sin eco. No registra el valor. Sin TTY falla: cada comando tiene su variable de un solo uso
 * (LINKY_AZURE_PAT_INPUT, LINKY_RIPOR_SESSION_INPUT, LINKY_CALENDAR_ICAL_INPUT).
 */
export async function readHiddenPrompt(prompt: string): Promise<string> {
  if (!input.isTTY) {
    throw new Error(
      "No hay terminal para la entrada oculta: pasa el valor por la variable de un solo uso del comando (LINKY_AZURE_PAT_INPUT, LINKY_RIPOR_SESSION_INPUT, LINKY_CALENDAR_ICAL_INPUT o LINKY_GITHUB_TOKEN_INPUT).",
    );
  }

  stderr.write(prompt);
  return new Promise((resolve, reject) => {
    const wasRaw = input.isRaw;
    const onData = (chunk: Buffer | string) => {
      const s = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      if (s === "\u0003") {
        cleanup();
        reject(new Error("Cancelado"));
        return;
      }
      if (s === "\n" || s === "\r" || s.endsWith("\n") || s.endsWith("\r")) {
        const value = buffer.join("").replace(/[\r\n]+$/, "");
        cleanup();
        stderr.write("\n");
        resolve(value);
      } else if (s === "\u007f" || s === "\b") {
        buffer.pop();
      } else {
        buffer.push(s);
      }
    };
    const buffer: string[] = [];
    const cleanup = () => {
      input.off("data", onData);
      try {
        input.setRawMode?.(wasRaw ?? false);
      } catch {
        /* ignore */
      }
      input.pause();
    };
    try {
      input.setRawMode?.(true);
    } catch {
      /* algunos entornos no soportan rawMode; caer a readline sin eco imperfecto */
      const rl = createInterface({ input, output: undefined, terminal: false });
      stderr.write("(entrada sin eco nativo)\n");
      rl.question("", (answer) => {
        rl.close();
        resolve(answer);
      });
      return;
    }
    input.resume();
    input.on("data", onData);
  });
}
