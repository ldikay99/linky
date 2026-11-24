/** Corre una vez en el proceso principal de vitest: carpeta temporal propia de la corrida (ver tempRoot.ts). */
import { createTestTempRoot } from "./tempRoot.js";

export default function setup() {
  return createTestTempRoot().teardown;
}
