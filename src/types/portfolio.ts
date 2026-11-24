export interface ProjectRecord {
  id: string;
  slug: string;
  title: string;
  summary: string;
  techStack: string[];
  liveUrl: string | null;
  repoUrl: string | null;
  isFeatured: boolean;
  isPublished: boolean;
  sortOrder: number;
}

export interface SkillGroupRecord {
  id: string;
  title: string;
  items: string[];
  isPublished: boolean;
  sortOrder: number;
}

export interface SkillMarqueeToken {
  label: string;
  outlined: boolean;
}

export interface SkillMarqueeRowRecord {
  id: string;
  direction: "left" | "right";
  shiftPercent: number;
  items: SkillMarqueeToken[];
  isPublished: boolean;
  sortOrder: number;
}

export interface ExperienceRecord {
  id: string;
  role: string;
  company: string;
  companyUrl: string | null;
  location: string;
  employmentType: string | null;
  period: string;
  isCurrent: boolean;
  summary: string | null;
  highlights: string[];
  techStack: string[];
  isPublished: boolean;
  sortOrder: number;
}

export interface PortfolioContent {
  projects: ProjectRecord[];
  experiences: ExperienceRecord[];
  skillGroups: SkillGroupRecord[];
  marqueeRows: SkillMarqueeRowRecord[];
}
