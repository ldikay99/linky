/**
 * azure hu-permission: «Puedo crear HU» por proyecto (ver azure/huPermission.ts).
 *   (sin opción)  dónde está activo y si el proyecto pedido lo tiene
 *   --check       solo comprueba en Azure (validateOnly: no crea nada)
 *   --on          comprueba y, si Azure lo permite, lo activa
 *   --off         lo quita
 * Es configuración propia: no escribe en Azure. En la web, el servidor guarda el permiso y lo pasa en LINKY_ACCESS.
 */
import { resolveAzureAccess } from "../azure/access.js";
import { DEMO_ORG, DEMO_PROJECT, mockAzure } from "../azure/fakeHttp.js";
import { defaultProject, resolveProjectName } from "../azure/explore.js";
import { createAzureReader } from "../azure/http.js";
import { checkHuCreate, grantHu, loadHuGrants, revokeHu } from "../azure/huPermission.js";
import { canCreateHu, huPlaceIn, writeScope } from "../azure/scope.js";
import { profileOrNull } from "../profile/auto.js";
import type { Argv } from "./args.js";
import { LinkyError, printJson } from "./output.js";

export async function runHuPermission(a: Argv, dataDir?: string): Promise<void> {
  const mock = a.has("--mock") || process.env.LINKY_AZURE_MODE === "mock";
  const profile = await profileOrNull(dataDir, { mock });
  const grants = await loadHuGrants(dataDir);
  const scope = writeScope();
  const acc = mock ? { organizationUrl: DEMO_ORG, auth: { pat: "doble-de-pruebas" }, fetchImpl: mockAzure().fetch } : await resolveAzureAccess({ org: a.arg("--org"), dataDir });
  const asked = a.arg("--project");
  const project = asked ? (mock ? asked : await resolveProjectName(acc, asked)) : mock ? DEMO_PROJECT : a.arg("--org") ? undefined : profile?.azure.project;
  let place = project ? { organizationUrl: acc.organizationUrl, project } : undefined;
  const lista = grants.map((g) => ({ organizacion: g.organizationUrl, proyecto: g.project, comprobado: g.checkedAt }));

  if (a.has("--off")) {
    if (!place) throw new LinkyError("Indica el proyecto: azure hu-permission --off --project <nombre>.");
    const had = await revokeHu(place, dataDir);
    printJson({ activo: false, organizacion: place.organizationUrl, proyecto: place.project, mensaje: had ? `Quitado: en «${place.project}» las HU vuelven a pedirse al líder.` : `No estaba activo en «${place.project}».` });
    return;
  }
  if (a.has("--on") || a.has("--check")) {
    // Sin proyecto pedido ni en el perfil: el de sus items más recientes.
    if (!place) place = { organizationUrl: acc.organizationUrl, project: await defaultProject(createAzureReader(acc)) };
    const r = await checkHuCreate({ ...acc, project: place.project });
    const on = a.has("--on") && r.puede;
    if (on) await grantHu(place, dataDir);
    printJson({
      ...r,
      activo: on || huPlaceIn(await loadHuGrants(dataDir), place),
      mensaje: r.puede
        ? on
          ? `Activo: en «${place.project}» creas, clonas y refinas tus HU (siempre con vista previa y tu aprobación). No se creó nada en Azure.`
          : `Azure te deja crear HU en «${place.project}». No se creó nada.`
        : `No se activó: ${r.detalle}`,
      ...(r.puede ? {} : { siguiente: "Si Azure no te deja, pídele la HU a tu líder (o que te dé permiso en el proyecto)." }),
    });
    return;
  }
  printJson({
    proyectos: lista,
    ...(place ? { organizacion: place.organizationUrl, proyecto: place.project, puedeCrearHu: canCreateHu(scope, profile ?? {}, place), activo: huPlaceIn(grants, place) } : {}),
    nota: "«Puedo crear HU»: con --on Linky lo comprueba en Azure (sin crear nada) y, si Azure lo permite, lo activa en ese proyecto. Con --off lo quita.",
  });
}
