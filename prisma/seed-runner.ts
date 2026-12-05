import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { scrypt, randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { Pool } from "pg";

import { slugify } from "../src/lib/slugify";
import {
  DEFAULT_JARVIS_PERSONA_PROMPT,
  DEFAULT_JARVIS_PERSONA_SUMMARY,
  DEFAULT_JARVIS_PERSONA_VERSION,
} from "../src/server/jarvis/default-persona";

import {
  seedExperiences,
  seedMarqueeRows,
  seedProjects,
  seedSkillGroups,
} from "./seed-data";

const scryptAsync = promisify(scrypt);

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derivedKey = (await scryptAsync(password, salt, 64)) as Buffer;
  return `${salt}:${derivedKey.toString("hex")}`;
}

function createPrisma() {
  const connectionString =
    process.env.DIRECT_DATABASE_URL ??
    process.env.DATABASE_URL_UNPOOLED ??
    process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error("No database URL configured for seeding");
  }

  const pool = new Pool({ connectionString });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  return { prisma, pool };
}

export interface SeedOptions {
  /** Wipe and recreate skills marquee + groups (local dev only). */
  resetCatalog?: boolean;
  /** Production/Vercel: create missing rows; sync seed-defined reference rows. */
  deploy?: boolean;
}

export async function runSeed(options: SeedOptions = {}) {
  const { resetCatalog = false, deploy = false } = options;
  const { prisma, pool } = createPrisma();

  const adminEmail = process.env.ADMIN_EMAIL ?? "admin@example.com";
  const adminPassword = process.env.ADMIN_PASSWORD ?? "ChangeMeNow123!";
  const adminName = process.env.ADMIN_NAME ?? "Site Admin";

  if (deploy) {
    const existingAdmin = await prisma.adminUser.findUnique({
      where: { email: adminEmail },
    });

    if (!existingAdmin) {
      const passwordHash = await hashPassword(adminPassword);
      await prisma.adminUser.create({
        data: { email: adminEmail, passwordHash, name: adminName },
      });
    }
  } else {
    const passwordHash = await hashPassword(adminPassword);
    await prisma.adminUser.upsert({
      where: { email: adminEmail },
      update: { passwordHash, name: adminName },
      create: { email: adminEmail, passwordHash, name: adminName },
    });
  }

  for (const project of seedProjects) {
    const slug = slugify(project.title);

    if (deploy) {
      const existing = await prisma.project.findUnique({ where: { slug } });
      if (existing) {
        continue;
      }
    }

    await prisma.project.upsert({
      where: { slug },
      update: {
        title: project.title,
        summary: project.summary,
        techStack: project.techStack,
        sortOrder: project.sortOrder,
        isPublished: true,
        isFeatured: true,
      },
      create: {
        slug,
        title: project.title,
        summary: project.summary,
        techStack: project.techStack,
        sortOrder: project.sortOrder,
        isPublished: true,
        isFeatured: true,
      },
    });
  }

  if (resetCatalog && !deploy) {
    await prisma.experience.deleteMany({});
  }

  for (const experience of seedExperiences) {
    const existing = await prisma.experience.findFirst({
      where: {
        role: experience.role,
        company: experience.company,
        period: experience.period,
      },
    });

    if (existing) {
      continue;
    }

    await prisma.experience.create({
      data: {
        role: experience.role,
        company: experience.company,
        companyUrl: experience.companyUrl,
        location: experience.location,
        employmentType: experience.employmentType,
        period: experience.period,
        isCurrent: experience.isCurrent,
        summary: experience.summary,
        highlights: experience.highlights,
        techStack: experience.techStack,
        sortOrder: experience.sortOrder,
        isPublished: true,
      },
    });
  }

  if (resetCatalog && !deploy) {
    await prisma.skillGroup.deleteMany({});
    await prisma.skillMarqueeRow.deleteMany({});
  }

  for (const group of seedSkillGroups) {
    const existing = await prisma.skillGroup.findFirst({
      where: { title: group.title },
    });

    if (existing) {
      continue;
    }

    await prisma.skillGroup.create({
      data: {
        title: group.title,
        items: group.items,
        sortOrder: group.sortOrder,
        isPublished: true,
      },
    });
  }

  for (const row of seedMarqueeRows) {
    const existing = await prisma.skillMarqueeRow.findFirst({
      where: { sortOrder: row.sortOrder, direction: row.direction },
    });

    if (existing) {
      continue;
    }

    await prisma.skillMarqueeRow.create({
      data: {
        direction: row.direction,
        shiftPercent: row.shiftPercent,
        items: row.items,
        sortOrder: row.sortOrder,
        isPublished: true,
      },
    });
  }

  // Seed JARVIS Persona v1 only when empty; update untouched v1 in place without overwriting user edits
  const existingPersonas = await prisma.personaConfig.findMany();
  const [firstPersona] = existingPersonas;
  if (existingPersonas.length === 0) {
    await prisma.personaConfig.create({
      data: {
        version: DEFAULT_JARVIS_PERSONA_VERSION,
        systemPrompt: DEFAULT_JARVIS_PERSONA_PROMPT,
        changeSummary: DEFAULT_JARVIS_PERSONA_SUMMARY,
        isActive: true,
      },
    });
  } else if (
    existingPersonas.length === 1 &&
    firstPersona &&
    firstPersona.version === DEFAULT_JARVIS_PERSONA_VERSION &&
    firstPersona.changeSummary === DEFAULT_JARVIS_PERSONA_SUMMARY
  ) {
    await prisma.personaConfig.update({
      where: { id: firstPersona.id },
      data: { systemPrompt: DEFAULT_JARVIS_PERSONA_PROMPT },
    });
  }

  await prisma.$disconnect();
  await pool.end();
}
