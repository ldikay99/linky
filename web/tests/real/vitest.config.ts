/** Solo para las pruebas reales con un proveedor de IA (tests/real/*.eval.ts): sin el candado de tests/support/noAi.ts. */
import { defineConfig } from "vitest/config";

export default defineConfig({
  root: ".",
  test: {
    include: ["tests/real/**/*.eval.ts"],
    environment: "node",
    hookTimeout: 120_000,
    globalSetup: ["tests/global-setup.ts"],
  },
});
