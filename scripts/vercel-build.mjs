import { execSync } from "node:child_process";

function run(command) {
  execSync(command, { stdio: "inherit" });
}

run("pnpm exec prisma generate");

const hasMigrateUrl =
  process.env.DIRECT_DATABASE_URL ??
  process.env.DATABASE_URL_UNPOOLED ??
  process.env.DATABASE_URL;
const skipDb = process.env.SKIP_DB_DEPLOY === "1";

if (!hasMigrateUrl || skipDb) {
  console.warn(
    "[vercel-build] Skipping prisma migrate deploy + seed (set DIRECT_DATABASE_URL or DATABASE_URL_UNPOOLED; unset SKIP_DB_DEPLOY to run).",
  );
} else {
  run("pnpm exec prisma migrate deploy");
  run("pnpm exec tsx prisma/seed-deploy.ts");
}

run("pnpm exec next build");
