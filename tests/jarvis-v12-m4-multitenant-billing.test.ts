import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const ROOT = process.cwd();

function read(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("JARVIS v12 M4 — Multi-Tenant SaaS Isolation & Billing", () => {
  it("declares Tenant model and composite tenantId unique constraints in Prisma", () => {
    const schema = read("prisma/schema.prisma");
    assert.ok(schema.includes("model Tenant {"));
    assert.ok(schema.includes("@@unique([tenantId, provider])"));
    assert.ok(schema.includes("@@unique([tenantId, name])"));
    assert.ok(schema.includes("@@unique([tenantId, version])"));
    assert.ok(schema.includes("@@unique([tenantId, dedupeKey])"));
    assert.ok(schema.includes("@@unique([tenantId, relativePath])"));
  });

  it("includes reversible Alembic 0005 migration with FORCE ROW LEVEL SECURITY", () => {
    const mig = read(
      "backend/alembic/versions/0005_jarvis_v12_m4_multitenant_rls.py",
    );
    assert.ok(mig.includes("FORCE ROW LEVEL SECURITY"));
    assert.ok(mig.includes("app.current_tenant_id"));
    assert.ok(mig.includes("def downgrade() -> None:"));

    const sessionPy = read("backend/app/db/session.py");
    assert.ok(sessionPy.includes("set_config('app.current_tenant_id'"));
  });

  it("exposes Next.js billing proxy routes and monochrome BillingPanel", () => {
    for (const rel of [
      "src/app/api/billing/status/route.ts",
      "src/app/api/billing/checkout/route.ts",
      "src/app/api/billing/webhook/route.ts",
      "src/components/admin/settings/BillingPanel.tsx",
    ]) {
      assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing ${rel}`);
    }

    const panel = read("src/components/admin/settings/BillingPanel.tsx");
    assert.ok(!/(yellow|gold|amber|#[0-9a-fA-F]{3,6})/.test(panel));
  });
});
