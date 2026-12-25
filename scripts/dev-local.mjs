import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const backend = path.join(root, "backend");

const colors = {
  api: "\x1b[36m",
  owner: "\x1b[35m",
  web: "\x1b[32m",
  reset: "\x1b[0m",
};

const children = new Set();
let shuttingDown = false;

function pipe(tag, color, stream) {
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      process.stdout.write(`${color}[${tag}]${colors.reset} ${line}\n`);
    }
  });
}

function start(tag, color, command, args, options = {}) {
  const child = spawn(command, args, {
    cwd: options.cwd ?? root,
    env: { ...process.env, ...options.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  pipe(tag, color, child.stdout);
  pipe(tag, color, child.stderr);
  child.on("error", (error) => {
    process.stderr.write(
      `${color}[${tag}]${colors.reset} failed to start: ${error.message}\n`,
    );
  });
  child.on("exit", (code, signal) => {
    children.delete(child);
    if (shuttingDown) return;
    const why = signal ?? code;
    process.stdout.write(
      `${color}[${tag}]${colors.reset} stopped (${why}). The other processes are still running.\n`,
    );
  });
}

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    child.kill("SIGTERM");
  }
  setTimeout(() => {
    for (const child of children) {
      child.kill("SIGKILL");
    }
    process.exit(0);
  }, 2500).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

function parseDotEnv(text) {
  const values = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

function readDotEnvFile() {
  try {
    return parseDotEnv(readFileSync(path.join(root, ".env"), "utf8"));
  } catch {
    return {};
  }
}

function readDotEnvValue(key) {
  return (process.env[key] ?? readDotEnvFile()[key] ?? "").trim();
}

function backendRedisUrl() {
  const configured =
    process.env.REDIS_URL?.trim() || readDotEnvValue("REDIS_URL");
  if (!configured) return "redis://127.0.0.1:6380/0";
  try {
    if (new URL(configured).hostname === "redis") {
      return "redis://127.0.0.1:6380/0";
    }
  } catch {
    return configured;
  }
  return configured;
}

const apiUrl = "http://127.0.0.1:8000";
const ownerUrl = "http://127.0.0.1:8001";
const fileEnv = readDotEnvFile();
const backendEnv = { ...fileEnv, ...process.env, REDIS_URL: backendRedisUrl() };

start(
  "api",
  colors.api,
  "uv",
  [
    "run",
    "uvicorn",
    "app.main:app",
    "--reload",
    "--host",
    "127.0.0.1",
    "--port",
    "8000",
  ],
  { cwd: backend, env: backendEnv },
);
start(
  "owner",
  colors.owner,
  "uv",
  [
    "run",
    "uvicorn",
    "app.owner_main:app",
    "--reload",
    "--host",
    "127.0.0.1",
    "--port",
    "8001",
  ],
  { cwd: backend, env: backendEnv },
);
start("web", colors.web, "pnpm", ["dev"], {
  env: {
    FASTAPI_INTERNAL_URL: apiUrl,
    OWNER_API_INTERNAL_URL: ownerUrl,
  },
});

process.stdout.write(
  [
    "Local dev",
    `  web    http://127.0.0.1:3000`,
    `  api    ${apiUrl}/api/health`,
    `  owner  ${ownerUrl}/api/owner/health`,
    "Ctrl+C stops all three.",
    "",
  ].join("\n"),
);
