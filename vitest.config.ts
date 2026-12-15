import { defineConfig } from "vitest/config";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Carpeta temporal propia de la corrida (también para la auditoría de secretos); se borra al terminar.
    globalSetup: ["tests/support/global-setup.ts"],
    // Ninguna prueba llama a un modelo real: se corta antes de salir.
    setupFiles: ["tests/support/noAi.ts"],
  },
  resolve: {
    alias: {
      "#": path.resolve(root, "agent"),
    },
  },
});
