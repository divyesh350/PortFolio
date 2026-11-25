/**
 * Compare row counts and pgvector between two Neon direct URLs before/after region cutover.
 *
 * Usage:
 *   NEON_US_DIRECT_URL=... NEON_SG_DIRECT_URL=... node scripts/neon-region-compare.mjs
 *
 * Falls back to DATABASE_URL_UNPOOLED as US when NEON_US_DIRECT_URL is unset.
 */

import pg from "pg";
import { TABLES } from "./neon-region-tables.mjs";

function normalizeSslUrl(url) {
  if (url.includes("sslmode=verify-full")) {
    return url.replace("sslmode=verify-full", "sslmode=require");
  }
  return url;
}

async function snapshot(connectionString, label) {
  const client = new pg.Client({
    connectionString: normalizeSslUrl(connectionString),
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();

  const counts = {};
  for (const table of TABLES) {
    const quoted = `"${table}"`;
    const res = await client.query(`SELECT COUNT(*)::int AS n FROM ${quoted}`);
    counts[table] = res.rows[0]?.n ?? 0;
  }

  const ext = await client.query(
    `SELECT extname FROM pg_extension WHERE extname IN ('vector') ORDER BY extname`,
  );
  const migrations = await client.query(
    `SELECT COUNT(*)::int AS n FROM "_prisma_migrations"`,
  );

  await client.end();

  return {
    label,
    counts,
    extensions: ext.rows.map((r) => r.extname),
    migrationRows: migrations.rows[0]?.n ?? 0,
  };
}

function printSnapshot(s) {
  console.log(`\n=== ${s.label} ===`);
  console.log(`extensions: ${s.extensions.join(", ") || "(none)"}`);
  console.log(`_prisma_migrations: ${s.migrationRows}`);
  for (const table of TABLES) {
    console.log(`  ${table}: ${s.counts[table]}`);
  }
}

async function main() {
  const usUrl =
    process.env.NEON_US_DIRECT_URL || process.env.DATABASE_URL_UNPOOLED;
  const sgUrl = process.env.NEON_SG_DIRECT_URL;

  if (!usUrl) {
    console.error("Set NEON_US_DIRECT_URL or DATABASE_URL_UNPOOLED.");
    process.exit(1);
  }

  const us = await snapshot(usUrl, "US (source)");
  printSnapshot(us);

  if (!sgUrl) {
    console.log("\nNEON_SG_DIRECT_URL not set — skipping destination compare.");
    return;
  }

  const sg = await snapshot(sgUrl, "Singapore (destination)");
  printSnapshot(sg);

  let mismatches = 0;
  for (const table of TABLES) {
    if (us.counts[table] !== sg.counts[table]) {
      console.error(
        `MISMATCH ${table}: US=${us.counts[table]} SG=${sg.counts[table]}`,
      );
      mismatches++;
    }
  }

  if (!sg.extensions.includes("vector")) {
    console.error("MISMATCH: vector extension missing on Singapore.");
    mismatches++;
  }

  if (us.migrationRows !== sg.migrationRows) {
    console.error(
      `MISMATCH _prisma_migrations: US=${us.migrationRows} SG=${sg.migrationRows}`,
    );
    mismatches++;
  }

  if (mismatches === 0) {
    console.log("\nOK — all compared tables and extensions match.");
  } else {
    console.error(`\nFAILED — ${mismatches} mismatch(es).`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
