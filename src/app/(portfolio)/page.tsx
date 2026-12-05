import { AboutSection } from "@/components/sections/about-section";
import { ContactSection } from "@/components/sections/contact-section";
import { ExperienceSection } from "@/components/sections/experience-section";
import { HeroSection } from "@/components/sections/hero-section";
import { SiteFooter } from "@/components/sections/site-footer";
import { SiteHeader } from "@/components/sections/site-header";
import { SkillsSection } from "@/components/sections/skills-section";
import { WorkSection } from "@/components/sections/work-section";
import { RecruiterAiWidget } from "@/components/portfolio/recruiter-ai-widget";
import { FALLBACK_PORTFOLIO } from "@/config/fallback-portfolio";
import {
  getPortfolioContent,
  hasActiveResumePublished,
} from "@/server/services/portfolio.service";

export default async function PortfolioPage() {
  const [content, hasResume] = await Promise.all([
    getPortfolioContent(),
    hasActiveResumePublished(),
  ]);

  const projects =
    content.projects.length > 0
      ? content.projects
      : FALLBACK_PORTFOLIO.projects;
  const skillGroups =
    content.skillGroups.length > 0
      ? content.skillGroups
      : FALLBACK_PORTFOLIO.skillGroups;
  const marqueeRows =
    content.marqueeRows.length > 0
      ? content.marqueeRows
      : FALLBACK_PORTFOLIO.marqueeRows;
  const experiences =
    content.experiences.length > 0
      ? content.experiences
      : FALLBACK_PORTFOLIO.experiences;

  return (
    <>
      <SiteHeader />
      <main className="z-content relative">
        <HeroSection hasResume={hasResume} />
        <WorkSection projects={projects} />
        <ExperienceSection experiences={experiences} />
        <SkillsSection skillGroups={skillGroups} marqueeRows={marqueeRows} />
        <AboutSection />
        <ContactSection hasResume={hasResume} />
      </main>
      <SiteFooter />
      <RecruiterAiWidget hasResume={hasResume} />
    </>
  );
}
