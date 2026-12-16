import { existsSync, readdirSync, rmSync } from "node:fs";

if (existsSync(".next/lock")) {
  throw new Error("Next.js build lock found. Wait for the build to finish.");
}

const targets = [".open-next", ".wrangler/smoke", ".wrangler/tmp", "tsconfig.tsbuildinfo"];

// Next.js keeps the running development server's output separate from builds.
if (existsSync(".next/dev/lock")) {
  console.log("Keeping .next/dev while the dev lock exists.");
  for (const name of readdirSync(".next")) {
    if (name !== "dev") targets.push(`.next/${name}`);
  }
} else {
  targets.push(".next");
}

for (const path of targets) {
  rmSync(path, { recursive: true, force: true });
}
