import { request } from "node:https";
import { describe, expect, it } from "vitest";
import { isAiHost } from "../../tests/support/noAi.js";
import { createAi } from "../server/ai/providers.js";
import { loadConfig } from "../server/config.js";

const why = (e: unknown): string => [String((e as Error)?.message ?? e), ...((e as Error)?.cause ? [why((e as Error).cause)] : [])].join(" ");

describe("las pruebas nunca llaman a una IA real", () => {
  it("una conexión a un proveedor se corta antes de salir, por fetch y por https", async () => {
    for (const host of ["api.deepseek.com", "generativelanguage.googleapis.com", "us-central1-aiplatform.googleapis.com", "api.openai.com"]) {
      expect(why(await fetch(`https://${host}/v1/x`).catch((e: unknown) => e))).toMatch(/IA real/);
      const e = await new Promise<Error>((r) => request({ host, path: "/" }).on("error", r).end());
      expect(e.message).toMatch(/IA real/);
    }
    expect(isAiHost("dev.azure.com")).toBe(false);
    expect(isAiHost("oauth2.googleapis.com")).toBe(false);
  });

  it("sin llaves heredadas del equipo, el servidor de las pruebas arranca sin proveedor", () => {
    expect(Object.keys(process.env).filter((k) => /^LINKY_AI_|_API_KEY$/.test(k))).toEqual([]);
    expect(createAi(loadConfig({ LINKY_WEB_TENANCY: "single" })).status.configured).toBe(false);
  });
});
