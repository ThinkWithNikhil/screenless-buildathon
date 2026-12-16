import { getCloudflareContext } from "@opennextjs/cloudflare";
import { runBackground } from "@/server/background-runner";
import { discover } from "@/server/discovery";

// The Worker passes a request-scoped binding only for a scheduled invocation.
// No cookies, secrets, public parameters or headers confer this capability.
export async function POST() {
  let env: CloudflareEnv;
  try { env = getCloudflareContext().env; } catch { return new Response(null, { status: 404 }); }
  if (!("HOME_CRON" in env) || env.HOME_CRON !== Symbol.for("screenless.home.cron") || !env.AUTH_DB)
    return new Response(null, { status: 404 });
  await runBackground(env.AUTH_DB, discover);
  return new Response(null, { status: 204 });
}
