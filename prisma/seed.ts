import "dotenv/config";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { scrypt, randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { Pool } from "pg";

import { slugify } from "../src/lib/slugify";

const scryptAsync = promisify(scrypt);

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derivedKey = (await scryptAsync(password, salt, 64)) as Buffer;
  return `${salt}:${derivedKey.toString("hex")}`;
}

const projects = [
  {
    title: "Mezudion AI API",
    summary:
      "A self-hosted AI gateway serving an open model through a clean REST API, on an isolated VM behind a Cloudflare Tunnel and Nginx, designed to grow into a SaaS product.",
    techStack: [
      "FastAPI",
      "Ollama",
      "Gemma",
      "PostgreSQL",
      "Docker Compose",
    ],
    sortOrder: 0,
  },
  {
    title: "Proinfra platform",
    summary:
      "As the sole engineer I own the whole production stack for a home services business: Next.js frontend, Django backend, Razorpay wallet and advance payments, WhatsApp messaging, Facebook Lead Ads webhooks and a self-managed server.",
    techStack: ["Next.js", "TypeScript", "Django", "Razorpay", "Docker"],
    sortOrder: 1,
  },
  {
    title: "Vendor app",
    summary:
      "A mobile app that takes a vendor from WhatsApp-OTP login to accepting a job, tracking progress, raising payments and topping up a wallet. Designed for low-literacy users.",
    techStack: ["Flutter", "Django", "Razorpay"],
    sortOrder: 2,
  },
  {
    title: "FieldCRM",
    summary:
      "A multi-tenant B2B SaaS CRM built for home services businesses, run under Mezudion Technologies.",
    techStack: ["Multi-tenant SaaS"],
    sortOrder: 3,
  },
  {
    title: "SiteFlow",
    summary:
      "Project management for painting and real-estate sites. It replaces an Excel tracker with materials, progress and billing in one place.",
    techStack: ["NestJS", "Next.js", "MongoDB"],
    sortOrder: 4,
  },
  {
    title: "LifeOS",
    summary:
      "A personal productivity system that turns daily work into an RPG, with XP, levels and a module for each part of life I track.",
    techStack: ["Gamification", "productivity"],
    sortOrder: 5,
  },
];

const skillGroups = [
  {
    title: "Frontend and mobile",
    items: ["Next.js", "React", "strict TypeScript", "Flutter"],
    sortOrder: 0,
  },
  {
    title: "Backend",
    items: ["NestJS", "Node.js", "Django", "FastAPI"],
    sortOrder: 1,
  },
  {
    title: "Data and infrastructure",
    items: [
      "MongoDB",
      "PostgreSQL",
      "Redis",
      "Bull queues",
      "Docker",
      "Nginx",
      "Cloudflare",
    ],
    sortOrder: 2,
  },
  {
    title: "AI engineering",
    items: [
      "Claude",
      "OpenAI and Groq APIs",
      "Ollama",
      "prompt engineering",
      "RAG",
    ],
    sortOrder: 3,
  },
];

const marqueeRows = [
  {
    direction: "left",
    shiftPercent: 16,
    sortOrder: 0,
    items: [
      { label: "Next.js", outlined: false },
      { label: "NestJS", outlined: true },
      { label: "Django", outlined: false },
      { label: "FastAPI", outlined: true },
      { label: "Next.js", outlined: false },
      { label: "NestJS", outlined: true },
    ],
  },
  {
    direction: "right",
    shiftPercent: 16,
    sortOrder: 1,
    items: [
      { label: "TypeScript", outlined: true },
      { label: "Flutter", outlined: false },
      { label: "MongoDB", outlined: true },
      { label: "PostgreSQL", outlined: false },
      { label: "Redis", outlined: true },
      { label: "Docker", outlined: false },
    ],
  },
  {
    direction: "left",
    shiftPercent: 16,
    sortOrder: 2,
    items: [
      { label: "Claude API", outlined: false },
      { label: "OpenAI", outlined: true },
      { label: "Groq", outlined: false },
      { label: "Ollama", outlined: true },
      { label: "RAG", outlined: false },
      { label: "Claude API", outlined: true },
    ],
  },
];

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  const adminEmail = process.env.ADMIN_EMAIL ?? "admin@example.com";
  const adminPassword = process.env.ADMIN_PASSWORD ?? "ChangeMeNow123!";
  const adminName = process.env.ADMIN_NAME ?? "Site Admin";

  const passwordHash = await hashPassword(adminPassword);

  await prisma.adminUser.upsert({
    where: { email: adminEmail },
    update: { passwordHash, name: adminName },
    create: { email: adminEmail, passwordHash, name: adminName },
  });

  for (const project of projects) {
    const slug = slugify(project.title);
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

  await prisma.skillGroup.deleteMany({});
  for (const group of skillGroups) {
    await prisma.skillGroup.create({
      data: {
        title: group.title,
        items: group.items,
        sortOrder: group.sortOrder,
        isPublished: true,
      },
    });
  }

  await prisma.skillMarqueeRow.deleteMany({});
  for (const row of marqueeRows) {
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

  await prisma.$disconnect();
  await pool.end();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});