import { defineConfig } from "vitest/config";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // La auditoría de secretos de las pruebas (y de los CLI que lanzan) va a un temporal, nunca a ~/.linky.
    env: { LINKY_SECRET_AUDIT_FILE: path.join(tmpdir(), "linky-test-secret-access.jsonl") },
  },
  resolve: {
    alias: {
      "#": path.resolve(root, "agent"),
    },
  },
});
