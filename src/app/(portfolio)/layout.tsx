import { PersonalInfoProvider } from "@/context/personal-info-context";
import { SmoothScrollProvider } from "@/components/motion/smooth-scroll-provider";
import { PortfolioMotion } from "@/components/motion/portfolio-motion";
import { IronManCanvas } from "@/components/three/iron-man-canvas";

export default function PortfolioLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <PersonalInfoProvider>
      <SmoothScrollProvider>
        <div className="portfolio-shell relative z-[var(--z-content)]">
          <IronManCanvas />
          <PortfolioMotion>{children}</PortfolioMotion>
        </div>
      </SmoothScrollProvider>
    </PersonalInfoProvider>
  );
}