import { describe, expect, it } from "vitest";
import { createMockAzureClient } from "../agent/lib/azure/client.js";
import { createEmptyProfile } from "../agent/lib/profile/store.js";
import { previewDayChanges } from "../agent/lib/apply/preview.js";
import { applyPreview } from "../agent/lib/apply/apply.js";
import { hashPreviewSnapshot } from "../agent/lib/apply/idempotency.js";
import { LinkyError } from "../agent/lib/cli/output.js";
import { resolveTargetState, isClosedLikeState } from "../agent/lib/azure/states.js";
import type { ProcessMeta } from "../agent/lib/types.js";
import { buildDayPlan } from "../agent/lib/planning/day.js";
import { tempDir } from "./support/tempDir.js";

function profileBase() {
  return createEmptyProfile({
    azure: { organizationUrl: "https://dev.azure.com/ExampleOrg", project: "Example Project", defaultTags: [] },
    workContext: { occupation: "Ingeniero de datos", projectContext: "Pipelines y reportes sintéticos de demo" },
    responsibility: { assignedDisplayName: "Persona Demo", responsibleTag: "RESPONSABLE-DEMO" },
    huCreation: "leader_or_third_party_only",
    taskClose: "ask_each_time",
    huClose: "leader_or_third_party",
  });
}

describe("close never automatic", () => {
  it("localiza Closed/Completed/4.Cerrado como close-like", () => {
    expect(isClosedLikeState({ name: "Closed" })).toBe(true);
    expect(isClosedLikeState({ name: "Completed" })).toBe(true);
    expect(isClosedLikeState({ name: "4.Cerrado" })).toBe(true);
    expect(isClosedLikeState({ name: "Entregado" })).toBe(false);
  });

  it("resolve entregado no elige Completed/Closed", () => {
    const meta: ProcessMeta = {
      workItemType: "Task",
      fields: [],
      states: [
        { name: "To Do" },
        { name: "In Progress" },
        { name: "Entregado" },
        { name: "Completed", category: "Completed" },
        { name: "Closed", category: "Completed" },
        { name: "4.Cerrado", category: "Completed" },
      ],
      transitions: [],
    };
    const r = resolveTargetState(meta, "entregado");
    expect(r.state).toBe("Entregado");
    expect(r.isCloseLike).toBe(false);
  });

  it("Linky no cierra: preview rechaza el intent cerrado con el comando que sigue; apply bloquea un cierre forjado", async () => {
    const { client, state } = createMockAzureClient();
    const seeded = await client.createWorkItem("Task", [
      { op: "add", path: "/fields/System.Title", value: "T" },
      { op: "add", path: "/fields/System.State", value: "Entregado" },
    ]);
    const profile = profileBase();
    profile.processCache = state.types;
    // force localized closed states into Task meta
    profile.processCache!.Task.states.push(
      { name: "Closed", category: "Completed" },
      { name: "4.Cerrado", category: "Completed" },
    );

    const plan = buildDayPlan(profile, {
      date: "2026-11-05",
      activities: [
        {
          id: "act-1",
          kind: "done",
          title: "T",
          shortDescription: "Terminé la validación del export sintético.",
          workItemId: seeded.id,
          parentHuId: 1,
          workItemType: "Task",
          minutesSpent: 30,
          evidenceLinks: ["https://example.com/e/1"],
          timeRange: { start: "09:00", end: "09:30" },
        },
      ],
    });
    // clear coverage questions for this unit by accepting gaps as warnings only - may still miss full day coverage
    const planLoose = { ...plan, missingQuestions: plan.missingQuestions.filter((q) => !/Hueco|timeRange|cobertura/i.test(q)) };

    const rejected = previewDayChanges(profile, planLoose, client, { intents: { "act-1": "cerrado" } });
    await expect(rejected).rejects.toBeInstanceOf(LinkyError);
    await expect(rejected).rejects.toMatchObject({
      message: expect.stringMatching(/Linky no cierra work items: el cierre lo hace el líder del equipo\. Intent cerrado en: act-1/),
      siguiente: `npm run linky -- preview --day <json> --intents '{"act-1":"entregado"}'`,
    });

    // Un preview editado a mano con un cierre (aunque traiga intent y hash válidos) no se aplica.
    const delivered = await previewDayChanges(profile, planLoose, client, { intents: { "act-1": "entregado" } });
    for (const toState of ["Closed", "4.Cerrado"]) {
      const forged = {
        ...delivered,
        changes: [{ op: "transition" as const, workItemId: seeded.id, clientKey: `forjado-${toState}`, toState, intent: "cerrado" as const, workItemTypeHint: "Task" }],
        snapshotHash: "",
      };
      forged.snapshotHash = hashPreviewSnapshot(forged);
      const dataDir = await tempDir("linky-close-");
      const result = await applyPreview(client, forged, { approved: true, approvedBy: "x", approvedSnapshotHash: forged.snapshotHash }, { dataDir, profile });
      expect(result.blocked.map((b) => b.reason)).toEqual(["Cierre bloqueado: Linky no cierra work items: el cierre lo hace el líder del equipo."]);
    }
    expect((await client.getWorkItem(seeded.id)).fields["System.State"]).toBe("Entregado");
  });
});
