import fs from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("@/server/session", () => ({ getCurrentActor: async () => null }));

import { parseBusinessConfig, setConfig } from "@/core/config/loader";
import { db } from "@/server/db";
import { syncConfigToDatabase } from "@/server/config-sync";
import { resetDb } from "./helpers";

const base = parse(fs.readFileSync(path.resolve(import.meta.dirname, "../../examples/internal-it.yaml"), "utf8"));
let resolveOidcUser: typeof import("@/server/auth").resolveOidcUser;
let entra: ReturnType<typeof parseBusinessConfig>["auth"]["oidc"][number];
let google: ReturnType<typeof parseBusinessConfig>["auth"]["oidc"][number];

beforeAll(async () => {
  const raw = structuredClone(base);
  raw.auth.oidc = [
    { id: "entra", type: "microsoft-entra-id", label: "Microsoft", envPrefix: "OIDC_ENTRA", allowedDomains: ["drhaupt.example"], autoProvision: true },
    { id: "google", type: "google", label: "Google", envPrefix: "OIDC_GOOGLE", allowedDomains: ["drhaupt.example"], autoProvision: true },
  ];
  const cfg = parseBusinessConfig(raw);
  setConfig(cfg);
  [entra, google] = cfg.auth.oidc as [typeof entra, typeof google];
  await resetDb();
  await syncConfigToDatabase(db, cfg);
  ({ resolveOidcUser } = await import("@/server/auth"));
});

describe("matching an SSO sign-in to an account", () => {
  it("Entra: uses the sign-in name, not an Email property set to a personal address", async () => {
    const id = await resolveOidcUser(entra, "oid-1", { email: "someone@hotmail.example", preferred_username: "D.Haupt@drhaupt.example", name: "D Haupt" });
    expect(id).not.toBeNull();
    expect((await db.user.findUniqueOrThrow({ where: { id: id! } })).email).toBe("d.haupt@drhaupt.example");
  });

  it("Entra: an Email property can't be used to take over another account", async () => {
    const victim = await db.user.create({ data: { email: "boss@drhaupt.example", name: "Boss" } });
    const id = await resolveOidcUser(entra, "oid-2", { email: "boss@drhaupt.example", preferred_username: "intruder@drhaupt.example" });
    expect(id).not.toBe(victim.id);
  });

  it("Entra: falls back to the email claim when there's no sign-in name", async () => {
    expect(await resolveOidcUser(entra, "oid-3", { email: "fallback@drhaupt.example" })).not.toBeNull();
  });

  it("still refuses other domains, and other providers keep using the email claim", async () => {
    expect(await resolveOidcUser(entra, "oid-4", { email: "x@drhaupt.example", preferred_username: "guest@hotmail.example" })).toBeNull();
    const g = await resolveOidcUser(google, "g-1", { email: "g.user@drhaupt.example", preferred_username: "ignored@other.example", email_verified: true });
    expect((await db.user.findUniqueOrThrow({ where: { id: g! } })).email).toBe("g.user@drhaupt.example");
  });
});
