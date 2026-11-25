/**
 * One-time Neon region copy (US direct → Singapore direct).
 *
 * Mode `data` (default): expects Singapore schema from `prisma migrate deploy`, then copies rows.
 * Mode `dump`: pg_dump | pg_restore (requires pg_dump major version ≥ server, e.g. PG 18).
 *
 * Usage:
 *   NEON_US_DIRECT_URL=... NEON_SG_DIRECT_URL=... node scripts/neon-region-copy.mjs
 *   NEON_REGION_COPY_MODE=dump ...   # optional pg_dump path
 *   PG_DUMP=/opt/homebrew/opt/postgresql@18/bin/pg_dump ...
 */

import { spawn, spawnSync } from "node:child_process";
import pg from "pg";
import { TABLES } from "./neon-region-tables.mjs";

function requireUrl(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`Missing ${name}.`);
    process.exit(1);
  }
  if (value.includes("-pooler.")) {
    console.error(`${name} must be a direct endpoint (no -pooler in host).`);
    process.exit(1);
  }
  return value;
}

function normalizeSslUrl(url) {
  if (url.includes("sslmode=verify-full") && !process.env.PGSSLROOTCERT) {
    return url.replace("sslmode=verify-full", "sslmode=require");
  }
  return url;
}

async function runPipe(dumpArgs, restoreArgs) {
  return new Promise((resolve, reject) => {
    const dump = spawn(process.env.PG_DUMP || "pg_dump", dumpArgs, {
      stdio: ["ignore", "pipe", "inherit"],
    });
    const restore = spawn(process.env.PG_RESTORE || "pg_restore", restoreArgs, {
      stdio: ["pipe", "inherit", "inherit"],
    });

    dump.stdout.pipe(restore.stdin);

    let dumpCode;

    dump.on("close", (code) => {
      dumpCode = code;
      if (code !== 0) {
        restore.kill();
        reject(new Error(`pg_dump exited with ${code}`));
      }
    });

    restore.on("close", (code) => {
      if (code !== 0 && code !== 1) {
        reject(new Error(`pg_restore exited with ${code}`));
        return;
      }
      if (dumpCode === 0) {
        resolve();
      }
    });

    dump.on("error", reject);
    restore.on("error", reject);
  });
}

async function columnTypes(client, table) {
  const res = await client.query(
    `SELECT column_name, data_type, udt_name
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1`,
    [table],
  );
  const map = new Map();
  for (const row of res.rows) {
    map.set(row.column_name, {
      dataType: row.data_type,
      udtName: row.udt_name,
    });
  }
  return map;
}

function serializeCell(value, dataType, udtName) {
  if (value === null || value === undefined) return null;
  if (dataType === "ARRAY") {
    return Array.isArray(value) ? value : value;
  }
  if (udtName === "vector" && typeof value === "string") {
    return value;
  }
  if (dataType === "json" || dataType === "jsonb") {
    if (typeof value === "object") {
      return JSON.stringify(value);
    }
    return value;
  }
  return value;
}

async function copyData(usUrl, sgUrl) {
  const us = new pg.Client({
    connectionString: normalizeSslUrl(usUrl),
    ssl: { rejectUnauthorized: false },
  });
  const sg = new pg.Client({
    connectionString: normalizeSslUrl(sgUrl),
    ssl: { rejectUnauthorized: false },
  });

  await us.connect();
  await sg.connect();

  for (const table of TABLES) {
    const quoted = `"${table}"`;
    const countRes = await us.query(`SELECT COUNT(*)::int AS n FROM ${quoted}`);
    const n = countRes.rows[0]?.n ?? 0;
    if (n === 0) {
      console.log(`  ${table}: 0 rows (skip)`);
      continue;
    }

    await sg.query(`DELETE FROM ${quoted}`);
    const types = await columnTypes(us, table);
    const { rows } = await us.query(`SELECT * FROM ${quoted}`);
    if (rows.length === 0) continue;
    const cols = Object.keys(rows[0]);

    for (const row of rows) {
      const placeholders = cols.map((_, i) => `$${i + 1}`).join(", ");
      const colList = cols.map((c) => `"${c}"`).join(", ");
      await sg.query(
        `INSERT INTO ${quoted} (${colList}) VALUES (${placeholders})`,
        cols.map((c) => {
          const meta = types.get(c);
          return serializeCell(row[c], meta?.dataType, meta?.udtName);
        }),
      );
    }

    console.log(`  ${table}: ${n} rows copied`);
  }

  const seqRes = await us.query(`
    SELECT sequence_name FROM information_schema.sequences
    WHERE sequence_schema = 'public'
  `);

  for (const { sequence_name } of seqRes.rows) {
    const quotedSeq = `"${sequence_name}"`;
    const tableCol = await us.query(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE column_default LIKE '%' || $1 || '%' LIMIT 1`,
      [sequence_name],
    );
    if (tableCol.rows.length === 0) continue;
    const { table_name, column_name } = tableCol.rows[0];
    const maxRes = await sg.query(
      `SELECT COALESCE(MAX("${column_name}"), 0)::bigint AS m FROM "${table_name}"`,
    );
    const next = BigInt(maxRes.rows[0].m) + 1n;
    await sg.query(`SELECT setval('${quotedSeq}', $1, false)`, [
      next.toString(),
    ]);
  }

  await sg.end();
  await us.end();
}

async function main() {
  const usUrl = requireUrl("NEON_US_DIRECT_URL");
  const sgUrl = requireUrl("NEON_SG_DIRECT_URL");
  const mode = process.env.NEON_REGION_COPY_MODE || "data";

  if (mode === "dump") {
    const dumpBin = process.env.PG_DUMP || "pg_dump";
    const version = spawnSync(dumpBin, ["--version"], { encoding: "utf8" });
    console.log(version.stdout?.trim() || version.stderr);
    console.log("Starting pg_dump → pg_restore (custom format)...");

    await runPipe(
      ["-Fc", "-v", "--no-owner", "--no-acl", "-d", normalizeSslUrl(usUrl)],
      [
        "-v",
        "--no-owner",
        "--no-acl",
        "--clean",
        "--if-exists",
        "-d",
        normalizeSslUrl(sgUrl),
      ],
    );
  } else {
    console.log(
      "Copying row data (schema must exist on Singapore — run prisma migrate deploy first)...",
    );
    await copyData(usUrl, sgUrl);
  }

  console.log("Copy finished. Run: pnpm db:neon:compare");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
