export const seedProjects = [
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

export const seedSkillGroups = [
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

export const seedExperiences = [
  {
    role: "Software Engineer",
    company: "Proinfra Company (DR Pro Company Pvt. Ltd)",
    companyUrl: null as string | null,
    location: "Bengaluru, India",
    employmentType: "Full-time",
    period: "June 2025 – Present",
    isCurrent: true,
    summary: null as string | null,
    highlights: [
      "Independently built and maintain the company’s production website, serving 500+ users and generating 450+ leads/month, owning frontend development, integrations, deployment, debugging, and production maintenance.",
      "Build full-stack applications using Next.js, TypeScript, NestJS, MongoDB, React Query, and Socket.IO, including authentication, Razorpay payments, wallets, coupons, notifications, and third-party integrations.",
      "Extended the Django/PostgreSQL CRM managing 36K+ leads across 77 employees and 640 vendors, implementing lead workflows, callbacks, quotations, status transitions, and operational features.",
      "Built and maintain 2 Flutter applications supporting vendor and employee workflows through production CRM APIs.",
      "Built Docker-based CI/CD using Docker Compose, GitHub Actions, Nginx, SSH, and UFW, with typical production deployment times of 3–5 minutes.",
      "Led incident response for a production Linux server compromised by cryptocurrency-mining malware, identifying malicious processes and persistence, removing the compromised account and malware, hardening access controls, and verifying production services.",
    ],
    techStack: [
      "Next.js",
      "TypeScript",
      "NestJS",
      "Django",
      "PostgreSQL",
      "MongoDB",
      "Flutter",
      "Docker",
      "Nginx",
    ],
    sortOrder: 0,
  },
  {
    role: "Frontend Developer Intern",
    company: "Gribbble",
    companyUrl: null,
    location: "Remote",
    employmentType: "Internship",
    period: "January 2025 – April 2025",
    isCurrent: false,
    summary: null,
    highlights: [
      "Shipped 2 production React applications for e-commerce and job-portal use cases using React.js, Zustand, Tailwind CSS, Razorpay, and REST APIs.",
      "Improved frontend responsiveness and rendering efficiency using useMemo and useCallback.",
    ],
    techStack: ["React.js", "Zustand", "Tailwind CSS", "Razorpay", "REST APIs"],
    sortOrder: 1,
  },
];

export const seedMarqueeRows = [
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