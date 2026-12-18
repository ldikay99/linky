import { tempDir } from "./support/tempDir.js";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadAzureOrgs, registerAzureOrg, unregisterAzureOrg } from "../agent/lib/azure/orgs.js";

describe("registro de organizaciones Azure", () => {
  it("desvincular quita la organización y pasa la principal a la siguiente", async () => {
    const dir = await tempDir("linky-orgs-");
    await registerAzureOrg({ organizationUrl: "https://dev.azure.com/Uno", auth: "pat" }, { primary: true, dataDir: dir });
    await registerAzureOrg({ organizationUrl: "https://dev.azure.com/Dos", auth: "pat" }, { dataDir: dir });
    const after = await unregisterAzureOrg("https://dev.azure.com/uno", dir);
    expect(after.orgs.map((o) => o.organizationUrl)).toEqual(["https://dev.azure.com/Dos"]);
    expect(after.primary).toBe("https://dev.azure.com/Dos");
    const empty = await unregisterAzureOrg("https://dev.azure.com/Dos", dir);
    expect(empty).toEqual({ primary: undefined, orgs: [] });
    expect((await loadAzureOrgs(dir)).orgs).toEqual([]);
  });

  it("con un token nuevo el vencimiento del anterior ya no vale, pero la etiqueta y la principal se conservan", async () => {
    const dir = await tempDir("linky-orgs-");
    const uno = "https://dev.azure.com/Uno";
    await registerAzureOrg({ organizationUrl: uno, auth: "pat", label: "Empresa", expiresOn: "2030-01-31" }, { primary: true, dataDir: dir });
    await registerAzureOrg({ organizationUrl: "https://dev.azure.com/Dos", auth: "pat" }, { dataDir: dir });
    // Un cambio que no es de token (p. ej. la principal) conserva el vencimiento.
    const same = await registerAzureOrg({ organizationUrl: uno, auth: "pat" }, { dataDir: dir });
    expect(same.orgs.find((o) => o.organizationUrl === uno)).toMatchObject({ label: "Empresa", expiresOn: "2030-01-31" });
    const changed = await registerAzureOrg({ organizationUrl: uno, auth: "pat" }, { dataDir: dir, newToken: true });
    const row = changed.orgs.find((o) => o.organizationUrl === uno)!;
    expect(row.expiresOn).toBeUndefined();
    expect(row.label).toBe("Empresa");
    expect(changed.primary).toBe(uno);
    // Si la persona indica el vencimiento del token nuevo, ese es el que queda.
    const dated = await registerAzureOrg({ organizationUrl: uno, auth: "pat", expiresOn: "2031-02-28" }, { dataDir: dir, newToken: true });
    expect(dated.orgs.find((o) => o.organizationUrl === uno)?.expiresOn).toBe("2031-02-28");
  });
});
