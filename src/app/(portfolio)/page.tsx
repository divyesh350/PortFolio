import { AboutSection } from "@/components/sections/about-section";
import { ContactSection } from "@/components/sections/contact-section";
import { HeroSection } from "@/components/sections/hero-section";
import { SiteFooter } from "@/components/sections/site-footer";
import { SiteHeader } from "@/components/sections/site-header";
import { SkillsSection } from "@/components/sections/skills-section";
import { WorkSection } from "@/components/sections/work-section";
import { FALLBACK_PORTFOLIO } from "@/config/fallback-portfolio";
import { getPortfolioContent } from "@/server/services/portfolio.service";

export default async function PortfolioPage() {
  const content = await getPortfolioContent();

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

  return (
  <>
      <SiteHeader />
      <main className="relative z-[var(--z-content)]">
        <HeroSection />
        <WorkSection projects={projects} />
        <SkillsSection skillGroups={skillGroups} marqueeRows={marqueeRows} />
        <AboutSection />
        <ContactSection />
      </main>
      <SiteFooter />
    </>
  );
}