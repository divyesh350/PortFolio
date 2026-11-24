"use client";

import { usePersonalInfo } from "@/context/personal-info-context";

export function SiteFooter() {
  const { identity, modelCredit, footerYear } = usePersonalInfo();

  return (
    <footer className="px-gutter pb-[calc(var(--safe-bottom)+32px)] text-ui-foot leading-relaxed text-mute">
      © {footerYear} {identity.fullName}
      <br />
      3D model “Iron Man Mark 85” by{" "}
      <a href={modelCredit.authorUrl} className="underline">
        {modelCredit.authorName}
      </a>{" "}
      on{" "}
      <a href={modelCredit.modelUrl} className="underline">
        Sketchfab
      </a>
      , licensed{" "}
      <a href={modelCredit.licenseUrl} className="underline">
        {modelCredit.licenseLabel}
      </a>
      . {modelCredit.modificationNote}
    </footer>
  );
}
