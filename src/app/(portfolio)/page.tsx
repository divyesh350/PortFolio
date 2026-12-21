import { PortfolioMotion } from "@/components/motion/portfolio-motion";
import { AboutSection } from "@/components/sections/about-section";
import { ContactSection } from "@/components/sections/contact-section";
import { ExperienceSection } from "@/components/sections/experience-section";
import { HeroSection } from "@/components/sections/hero-section";
import { SiteFooter } from "@/components/sections/site-footer";
import { SiteHeader } from "@/components/sections/site-header";
import { SkillsSection } from "@/components/sections/skills-section";
import { WorkSection } from "@/components/sections/work-section";
import { getPublicPortfolio } from "@/server/services/portfolio.service";

export default async function PortfolioPage() {
  const { projects, experiences, hasResume, skillGroups, marqueeRows } =
    await getPublicPortfolio();

  return (
    <PortfolioMotion>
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
    </PortfolioMotion>
  );
}
