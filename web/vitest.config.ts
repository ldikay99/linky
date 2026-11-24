import { tmpdir } from "node:os";
import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  root: ".",
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    testTimeout: 30_000,
    globalSetup: ["tests/global-setup.ts"],
    // La auditoría de secretos de las pruebas (y de los CLI que lanzan) va a un temporal, nunca a ~/.linky.
    env: { LINKY_SECRET_AUDIT_FILE: path.join(tmpdir(), "linky-web-test-secret-access.jsonl") },
  },
});
