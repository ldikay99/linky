import { defineConfig } from "vitest/config";

export default defineConfig({
  root: ".",
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    testTimeout: 30_000,
    // Cerrar servidores, navegador y procesos tarda más cuando corre toda la suite a la vez.
    hookTimeout: 120_000,
    // Carpeta temporal propia de la corrida (también para la auditoría de secretos); se borra al terminar.
    globalSetup: ["tests/global-setup.ts"],
    // Ninguna prueba llama a un modelo real: se corta antes de salir.
    // Con LINKY_E2E_ARTIFACTS, el rastro de cada prueba de interfaz que falle (tests/e2e/rastro.ts).
    setupFiles: ["../tests/support/noAi.ts", "tests/e2e/rastro.ts"],
  },
});
