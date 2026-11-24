import "dotenv/config";

import { runSeed } from "./seed-runner";

async function main() {
  await runSeed({ resetCatalog: true });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
