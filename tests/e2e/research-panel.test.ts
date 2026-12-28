import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { compile } from "tailwindcss";

const local = createRequire(join(process.cwd(), "package.json"));
const bundler = createRequire(local.resolve("tsx"))("esbuild");
const chrome = process.env.CHROME_BIN || "google-chrome";
const available = spawnSync(chrome, ["--version"]).status === 0;

test(
  "research work shows scoped results and wraps long sources in Chrome",
  { skip: !available && !process.env.GITHUB_ACTIONS },
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "jarvis-research-"));
    try {
      const css = await compile(
        ["theme", "preflight", "utilities"]
          .map((name) =>
            readFileSync(local.resolve("tailwindcss/" + name + ".css"), "utf8"),
          )
          .join("\n"),
      );
      const component = "src/components/jarvis/shared/research-work.tsx";
      const styles = css.build(
        readFileSync(component, "utf8").split(/[\s"<>]+/),
      );
      bundler.buildSync({
        stdin: {
          contents: `
 import {createRoot} from "react-dom/client";
 import {QueryClientProvider,QueryClient} from "@tanstack/react-query";
 import {ResearchWork} from "./src/components/jarvis/shared/research-work";
 window.fetch=async(url)=>{
 if(!String(url).includes("conversationId=thread%2Fone")) throw Error("missing conversation");
 return Response.json({runtime:"v2",total:1,items:[{id:"one",kind:"specialist.research",title:"topic".repeat(40),state:"succeeded",createdAt:"2026-12-28",updatedAt:"2026-12-28",resultText:"Fixture https://example.org/"+"s".repeat(300)}]});
 };
 createRoot(document.querySelector("main")).render(<QueryClientProvider client={new QueryClient()}><ResearchWork conversationId="thread/one"/></QueryClientProvider>);
 const timer=setInterval(()=>{
 const toggle=document.querySelector("summary");
 if(!toggle)return;
 clearInterval(timer);
 toggle.click();
 const section=document.querySelector("section");
 if(document.querySelector("details").open && section.innerText.includes("Fixture") && section.scrollWidth<=section.clientWidth && document.querySelector("a").getAttribute("href")==="/tasks")document.body.dataset.verified="yes";
 },50);
 `,
          loader: "tsx",
          resolveDir: process.cwd(),
        },
        outfile: join(folder, "panel.js"),
        bundle: true,
        jsx: "automatic",
        alias: { "@": join(process.cwd(), "src") },
        define: {
          "process.env.NODE_ENV": '"production"',
          "process.env": "{}",
          "process.env.__NEXT_ROUTER_BASEPATH": '""',
        },
      });
      const page = join(folder, "index.html");
      writeFileSync(
        page,
        "<!doctype html><style>" +
          styles +
          '</style><body><main style="max-width:264px"></main><script>window.onerror=(message)=>document.body.dataset.error=message</script><script src="panel.js"></script></body>',
      );
      for (const size of ["390,844", "1366,768", "1440,900"]) {
        const result = spawnSync(
          chrome,
          [
            "--headless",
            "--disable-gpu",
            "--disable-background-networking",
            "--no-first-run",
            "--user-data-dir=" + join(folder, size),
            "--window-size=" + size,
            "--virtual-time-budget=3500",
            "--dump-dom",
            pathToFileURL(page).href,
          ],
          { encoding: "utf8", timeout: 25000 },
        );
        assert.equal(
          result.status,
          0,
          result.stderr?.slice(-1400) || String(result.error),
        );
        assert.ok(
          result.stdout.includes('data-verified="yes"'),
          size + " " + result.stdout.slice(-1100),
        );
      }
    } finally {
      rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
    }
  },
);
