import { defineConfig } from "vitest/config";

export default defineConfig({
  root: ".",
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    testTimeout: 30_000,
    // Carpeta temporal propia de la corrida (también para la auditoría de secretos); se borra al terminar.
    globalSetup: ["tests/global-setup.ts"],
    // Ninguna prueba llama a un modelo real: se corta antes de salir.
    setupFiles: ["../tests/support/noAi.ts"],
  },
});
