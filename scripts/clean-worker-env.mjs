// OpenNext 1.21 embeds local dotenv files. Use Worker bindings exclusively.
import { writeFileSync, readdirSync, unlinkSync } from "node:fs";
writeFileSync(".open-next/cloudflare/next-env.mjs", "export const production = {}, development = {}, test = {};\n");
const dir = ".open-next/server-functions/default";
for (const name of readdirSync(dir)) {
  if (/^\.env($|\.)/.test(name)) unlinkSync(dir + "/" + name);
}
