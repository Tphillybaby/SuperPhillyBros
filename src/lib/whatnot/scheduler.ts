import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

const issuer = "https://token.actions.githubusercontent.com";
const github = createRemoteJWKSet(new URL(issuer + "/.well-known/jwks"));
// Only this repository's main-branch schedule can trigger the internal worker.
// The job cannot supply product IDs, prices, or any other business input.
export async function trustedSchedule(
  header: string | null,
  keys: JWTVerifyGetKey = github,
) {
  if (!header?.startsWith("Bearer ") || header.length > 10000) return false;
  try {
    const { payload } = await jwtVerify(header.slice(7), keys, {
      issuer,
      audience: "https://superphillybros.com/api/cron/whatnot",
      algorithms: ["RS256"],
      maxTokenAge: "5m",
      requiredClaims: ["exp", "iat"],
    });
    return (
      payload.repository_id === "1366561402" &&
      payload.ref === "refs/heads/main" &&
      payload.workflow_ref ===
        "Tphillybaby/SuperPhillyBros/.github/workflows/whatnot.yml@refs/heads/main" &&
      (payload.event_name === "schedule" ||
        payload.event_name === "workflow_dispatch")
    );
  } catch {
    return false;
  }
}
