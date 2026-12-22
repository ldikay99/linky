/**
 * Adaptador eve (agent/tools): usa la misma credencial que `azure connect` (PAT por organización, la principal por
 * defecto) y no solo el PAT global. Sin red: fetch falso, secretos en memoria y datos en un temporal.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import applyTool from "../agent/tools/linky_apply_azure_changes.js";
import previewTool from "../agent/tools/linky_preview_azure_changes.js";
import statusTool from "../agent/tools/linky_status.js";
import { hashPreviewSnapshot } from "../agent/lib/apply/idempotency.js";
import { registerAzureOrg, saveOrgPat } from "../agent/lib/azure/orgs.js";
import { createEmptyProfile, saveProfile } from "../agent/lib/profile/store.js";
import { openSecretStore, clearSessionSecretsForTests } from "../agent/lib/security/secretStore.js";
import type { ApplyPreview } from "../agent/lib/types.js";
import { tempDir } from "./support/tempDir.js";

const PRINCIPAL = "https://dev.azure.com/OrgPrincipal";
const OTRA = "https://dev.azure.com/OrgOtra";
const ORG_PAT = "pat-sintetico-org-principal-0000000000";
const OTRA_PAT = "pat-sintetico-org-otra-00000000000000";
const GLOBAL_PAT = "pat-sintetico-global-000000000000000";

const ENV = ["LINKY_SECRET_BACKEND", "LINKY_AZURE_PAT", "LINKY_AZURE_MODE"] as const;
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  process.env.LINKY_SECRET_BACKEND = "session";
  process.env.LINKY_AZURE_PAT = GLOBAL_PAT; // PAT global por variable: nunca se lee el llavero real
  delete process.env.LINKY_AZURE_MODE;
});
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  clearSessionSecretsForTests();
  vi.unstubAllGlobals();
});

async function setup() {
  const dataDir = await tempDir("linky-eve-");
  await saveProfile(
    createEmptyProfile({
      azure: { organizationUrl: PRINCIPAL, project: "Proyecto Demo", defaultTags: [], identity: { id: "1", displayName: "Persona Demo" } },
      workContext: { occupation: "Analista", projectContext: "Tableros sintéticos" },
      responsibility: {},
    }),
    dataDir,
  );
  await registerAzureOrg({ organizationUrl: PRINCIPAL, auth: "pat" }, { primary: true, dataDir });
  await registerAzureOrg({ organizationUrl: OTRA, auth: "pat" }, { dataDir });
  const store = await openSecretStore("session");
  await saveOrgPat(store, PRINCIPAL, ORG_PAT);
  await saveOrgPat(store, OTRA, OTRA_PAT);
  // Cada petición a Azure: a qué URL fue y con qué PAT.
  const seen: Array<{ url: string; pat: string }> = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const auth = String((init?.headers as Record<string, string>)?.Authorization ?? "");
    seen.push({ url: String(url), pat: Buffer.from(auth.replace(/^Basic /, ""), "base64").toString().slice(1) });
    return new Response(JSON.stringify({ id: 7, rev: 3, fields: { "System.Title": "T" } }), { status: 200, headers: { "content-type": "application/json" } });
  });
  return { dataDir, seen };
}

function updatePreview(): ApplyPreview {
  const p: ApplyPreview = {
    generatedAt: "2026-11-24T15:00:00.000Z",
    changes: [{ op: "update", workItemId: 7, clientKey: "update::7", fields: { "System.History": "<div>Avance</div>" } }],
    humanSummary: ["Actualizar #7"],
    requiresExplicitApproval: true,
    snapshotHash: "",
  };
  p.snapshotHash = hashPreviewSnapshot(p);
  return p;
}

const run = (tool: { execute?: unknown }, input: unknown) => (tool.execute as (i: unknown) => Promise<any>)(input);

describe("adaptador eve: PAT por organización como azure connect", () => {
  it("apply usa el PAT de la organización principal, no el global; con org, el de esa organización", async () => {
    const { dataDir, seen } = await setup();
    const preview = updatePreview();
    const approve = { dataDir, approvedBy: "Persona Demo", approvedSnapshotHash: preview.snapshotHash, preview };

    const first = await run(applyTool, approve);
    expect(first.applied).toHaveLength(1);
    expect(seen.map((s) => [new URL(s.url).pathname.split("/")[1], s.pat])).toEqual([["OrgPrincipal", ORG_PAT]]);

    seen.length = 0;
    const other = { ...updatePreview(), changes: [{ op: "update" as const, workItemId: 7, clientKey: "update::7::otra", fields: { "System.History": "<div>Otra</div>" } }] };
    other.snapshotHash = hashPreviewSnapshot(other);
    await run(applyTool, { ...approve, org: OTRA, approvedSnapshotHash: other.snapshotHash, preview: other });
    expect(seen.map((s) => [new URL(s.url).pathname.split("/")[1], s.pat])).toEqual([["OrgOtra", OTRA_PAT]]);
    expect(seen.some((s) => s.pat === GLOBAL_PAT)).toBe(false);
  });

  it("status informa el PAT de la organización principal; preview rechaza cerrar con el comando que sigue", async () => {
    const { dataDir } = await setup();
    expect(await run(statusTool, { dataDir })).toMatchObject({ configured: true, organizationUrl: PRINCIPAL });
    const close = await run(previewTool, { dataDir, date: "2026-11-24", intents: { a1: "cerrado" }, activities: [] });
    expect(close).toMatchObject({ ok: false, siguiente: `npm run linky -- preview --day <json> --intents '{"a1":"entregado"}'` });
  });
});
