/** Un perfil guardado con los nombres de política de antes (scrum_or_…) sigue diciendo lo mismo con los de ahora. */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { createEmptyProfile, loadProfile, saveProfile } from "../agent/lib/profile/store.js";
import { tempDir } from "./support/tempDir.js";

it("lee las políticas de antes y las guarda con su nombre de ahora", async () => {
  const dir = await tempDir("politicas-");
  const azure = { organizationUrl: "https://dev.azure.com/ExampleOrg", project: "Datos", defaultTags: [] };
  const profile = createEmptyProfile({ azure, workContext: { occupation: "Datos", projectContext: "Tableros" }, huCreation: "scrum_or_third_party_only" as never, taskClose: "scrum_or_third_party" as never, taskDelivery: "same_user" });
  expect(profile).toMatchObject({ huCreation: "leader_or_third_party_only", huRefine: "leader_or_third_party_only", taskClose: "leader_or_third_party", taskDelivery: "same_user" });
  const file = await saveProfile(profile, dir);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ ...profile, huCreation: "scrum_or_third_party_only", huClose: "scrum_or_third_party" }));
  expect(await loadProfile(dir)).toMatchObject({ huCreation: "leader_or_third_party_only", huClose: "leader_or_third_party" });
});
