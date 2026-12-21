import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { Pool } from "pg";

const connectionString =
  process.env.DIRECT_DATABASE_URL ??
  process.env.DATABASE_URL_UNPOOLED ??
  process.env.DATABASE_URL;
const pool = new Pool({ connectionString });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

async function main() {
  console.log("🌱 Seeding database...");

  // Create AppSettings
  await prisma.appSettings.upsert({
    where: { id: "singleton" },
    create: { id: "singleton", assistantName: "JARVIS" },
    update: { assistantName: "JARVIS" },
  });
  console.log("✅ AppSettings created/updated");

  // Create JarvisSettings
  await prisma.jarvisSettings.upsert({
    where: { id: "singleton" },
    create: {
      id: "singleton",
      assistantName: "JARVIS",
      activeVoiceProvider: "edge",
      voiceCallAutoSend: true,
      orchestrationMode: "auto",
      maxParallelAgents: 4,
      ragTopK: 4,
      murfMonthlyCharCap: 100000,
      pairedEdgeVoiceId: "en-US-ChristopherNeural",
      behaviorStyleTone: "efficient",
      behaviorWarmth: "default",
      behaviorEnthusiasm: "default",
      behaviorEmoji: "default",
      behaviorVisualAnswers: "default",
      behaviorHeadersLists: "default",
      commandCenterLayoutJson: undefined,
      dashboardTimezonesJson: ["Asia/Kolkata", "UTC", "America/Los_Angeles"],
      pinnedMicroAppsJson: [],
      vaultRouterEnabled: true,
      voiceEngineMode: "classic",
      liveVoiceStandbySec: 25,
      runtimePreset: "auto",
      wikiAutoCompileEnabled: true,
      tier1FastReadsEnabled: true,
    },
    update: {},
  });
  console.log("✅ JarvisSettings created/updated");

  // Create sample portfolio content
  const projects = [
    {
      slug: "jarvis-platform",
      title: "JARVIS AI Platform",
      summary:
        "A production-grade personal AI assistant with chat, skills, artifacts, Life OS, browser automation, and Obsidian integration.",
      techStack: [
        "Next.js",
        "TypeScript",
        "FastAPI",
        "PostgreSQL",
        "Redis",
        "Docker",
      ],
      liveUrl: "https://jarvis.mezudion.com",
      repoUrl: "https://github.com/divyesh350/jarvis",
      isFeatured: true,
      isPublished: true,
      sortOrder: 1,
      externalKey: "proj:jarvis-platform",
      contentHash: "jarvis-platform-hash",
    },
    {
      slug: "mezudion-tech",
      title: "Mezudion Technologies",
      summary:
        "Co-founded web and digital marketing agency building sites and software for SMBs across India.",
      techStack: ["React", "Node.js", "WordPress", "SEO", "Digital Marketing"],
      liveUrl: "https://mezudion.com",
      isFeatured: true,
      isPublished: true,
      sortOrder: 2,
      externalKey: "proj:mezudion-tech",
      contentHash: "mezudion-tech-hash",
    },
    {
      slug: "portfolio-v2",
      title: "Interactive 3D Portfolio",
      summary:
        "Personal portfolio with Iron Man 3D scene, GSAP animations, horizontal pin track, and recruiter AI widget.",
      techStack: [
        "Next.js",
        "Three.js",
        "GSAP",
        "React Three Fiber",
        "Tailwind CSS",
      ],
      liveUrl: "https://divyesh.mezudion.com",
      repoUrl: "https://github.com/divyesh350/portfolio",
      isFeatured: true,
      isPublished: true,
      sortOrder: 3,
      externalKey: "proj:portfolio-v2",
      contentHash: "portfolio-v2-hash",
    },
  ];

  for (const project of projects) {
    await prisma.project.upsert({
      where: { slug: project.slug },
      create: project,
      update: project,
    });
  }
  console.log("✅ Projects seeded");

  const experiences = [
    {
      role: "Full-Stack & AI Engineer",
      company: "Mezudion Technologies",
      companyUrl: "https://mezudion.com",
      location: "Bengaluru, India",
      employmentType: "Full-time",
      period: "2022 - Present",
      isCurrent: true,
      summary:
        "Co-founder and lead engineer. Built production platforms end-to-end and AI systems on top.",
      highlights: [
        "Built JARVIS AI Platform from scratch (Next.js + FastAPI + PostgreSQL)",
        "Designed and deployed multi-tenant SaaS infrastructure on Docker",
        "Integrated LLM providers (Gemini, OpenAI) with custom routing and cost optimization",
        "Implemented browser automation for job applications using Playwright/CDP",
      ],
      techStack: [
        "TypeScript",
        "Next.js",
        "FastAPI",
        "PostgreSQL",
        "Docker",
        "Redis",
        "Three.js",
      ],
      isPublished: true,
      sortOrder: 1,
      externalKey: "exp:mezudion",
      highlightsHash: "mezudion-highlights",
    },
    {
      role: "Full-Stack Developer",
      company: "Freelance",
      location: "Remote",
      employmentType: "Contract",
      period: "2020 - 2022",
      isCurrent: false,
      summary:
        "Built custom web applications for clients across various industries.",
      highlights: [
        "Developed 15+ production web applications using React, Node.js, and PostgreSQL",
        "Implemented CI/CD pipelines with GitHub Actions and Docker",
        "Optimized database queries reducing load times by 60%",
      ],
      techStack: ["React", "Node.js", "PostgreSQL", "Docker", "AWS"],
      isPublished: true,
      sortOrder: 2,
      externalKey: "exp:freelance",
      highlightsHash: "freelance-highlights",
    },
  ];

  for (const exp of experiences) {
    await prisma.experience.upsert({
      where: { externalKey: exp.externalKey! },
      create: exp,
      update: exp,
    });
  }
  console.log("✅ Experiences seeded");

  const skillGroups = [
    {
      title: "Core",
      items: [
        "TypeScript",
        "React",
        "Next.js",
        "Node.js",
        "PostgreSQL",
        "Docker",
      ],
      isPublished: true,
      sortOrder: 1,
    },
    {
      title: "AI/ML",
      items: [
        "Gemini",
        "OpenAI",
        "LangChain",
        "RAG",
        "Vector DB",
        "Prompt Engineering",
      ],
      isPublished: true,
      sortOrder: 2,
    },
    {
      title: "Infrastructure",
      items: [
        "Linux",
        "Nginx",
        "Caddy",
        "PostgreSQL",
        "Redis",
        "GitHub Actions",
        "Cloudflare",
      ],
      isPublished: true,
      sortOrder: 3,
    },
    {
      title: "Frontend",
      items: [
        "Tailwind CSS",
        "GSAP",
        "Three.js",
        "React Three Fiber",
        "Framer Motion",
      ],
      isPublished: true,
      sortOrder: 4,
    },
  ];

  for (const group of skillGroups) {
    await prisma.skillGroup.upsert({
      where: { id: `skill-group-${group.sortOrder}` },
      create: { id: `skill-group-${group.sortOrder}`, ...group },
      update: group,
    });
  }
  console.log("✅ Skill groups seeded");

  const marqueeRows = [
    {
      direction: "left",
      shiftPercent: 16,
      items: [
        { label: "TypeScript", outlined: false },
        { label: "React", outlined: true },
        { label: "Next.js", outlined: false },
        { label: "FastAPI", outlined: true },
        { label: "PostgreSQL", outlined: false },
        { label: "Docker", outlined: true },
        { label: "Redis", outlined: false },
        { label: "Gemini", outlined: true },
      ],
      isPublished: true,
      sortOrder: 1,
    },
    {
      direction: "right",
      shiftPercent: 16,
      items: [
        { label: "Tailwind", outlined: false },
        { label: "GSAP", outlined: true },
        { label: "Three.js", outlined: false },
        { label: "LangChain", outlined: true },
        { label: "pgvector", outlined: false },
        { label: "Playwright", outlined: true },
      ],
      isPublished: true,
      sortOrder: 2,
    },
  ];

  for (const row of marqueeRows) {
    await prisma.skillMarqueeRow.upsert({
      where: { id: `marquee-${row.sortOrder}` },
      create: { id: `marquee-${row.sortOrder}`, ...row },
      update: row,
    });
  }
  console.log("✅ Marquee rows seeded");

  // Life OS sample data
  const areas = [
    {
      slug: "health",
      name: "Health",
      icon: "heart",
      colorToken: "red",
      sortOrder: 1,
    },
    {
      slug: "career",
      name: "Career",
      icon: "briefcase",
      colorToken: "blue",
      sortOrder: 2,
    },
    {
      slug: "finance",
      name: "Finance",
      icon: "dollar-sign",
      colorToken: "green",
      sortOrder: 3,
    },
    {
      slug: "learning",
      name: "Learning",
      icon: "book-open",
      colorToken: "purple",
      sortOrder: 4,
    },
  ];

  // Migration 0021 enforces a partial unique index outside Prisma's unique inputs.
  // Preserve customized areas when the single-owner seed is run again.
  await prisma.lifeArea.createMany({
    data: areas.map((area) => ({
      ...area,
      tenantId: "default",
      ownerId: "default",
    })),
    skipDuplicates: true,
  });
  console.log("✅ Life areas seeded");

  console.log("🎉 Seeding completed!");
}

main()
  .catch((e) => {
    console.error("❌ Seeding failed:", e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
