import path from "node:path";
import { linkyDataDir } from "../security/paths.js";
import { assertNoSecretInObject } from "../security/secrets.js";
import { readJsonFileOr, writePrivateJson } from "../storage/jsonFile.js";
import type { RiporProfile } from "./types.js";
import { emptyRiporProfile } from "./setup.js";

export function riporProfilePath(dataDir?: string): string {
  return path.join(linkyDataDir(dataDir), "ripor-profile.json");
}

export function loadRiporProfile(dataDir?: string): Promise<RiporProfile | null> {
  return readJsonFileOr<RiporProfile | null>(riporProfilePath(dataDir), null);
}

export async function saveRiporProfile(profile: RiporProfile, dataDir?: string): Promise<string> {
  assertNoSecretInObject(profile);
  const p = riporProfilePath(dataDir);
  await writePrivateJson(p, profile);
  return p;
}

export async function loadOrEmptyRiporProfile(dataDir?: string): Promise<RiporProfile> {
  return (await loadRiporProfile(dataDir)) ?? emptyRiporProfile();
}
