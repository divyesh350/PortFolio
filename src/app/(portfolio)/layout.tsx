import { PersonalInfoProvider } from "@/context/personal-info-context";
import { SmoothScrollProvider } from "@/components/motion/smooth-scroll-provider";
import { IronManCanvas } from "@/components/three/iron-man-canvas";

export default function PortfolioLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <PersonalInfoProvider>
      <SmoothScrollProvider>
        <div className="portfolio-shell z-content relative">
          <IronManCanvas />
          {children}
        </div>
      </SmoothScrollProvider>
    </PersonalInfoProvider>
  );
}
