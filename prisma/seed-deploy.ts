import "dotenv/config";

import { runSeed } from "./seed-runner";

async function main() {
  console.log("[seed-deploy] Applying idempotent reference seed…");
  await runSeed({ deploy: true });
  console.log("[seed-deploy] Done.");
}

main().catch((error) => {
  console.error("[seed-deploy] Failed:", error);
  process.exit(1);
});
