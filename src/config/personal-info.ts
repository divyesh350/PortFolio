import type { PersonalInfo } from "@/types/personal-info";

export const PERSONAL_INFO: PersonalInfo = {
  identity: {
    brandMark: "DB",
    firstName: "Divyesh",
    lastName: "Bakaraniya",
    fullName: "Divyesh Bakaraniya",
    roleTitle: "Full-Stack & AI Engineer",
    metaDescription:
      "Portfolio of Divyesh Bakaraniya, full-stack engineer in Bengaluru building production platforms and AI systems.",
  },
  navigation: [
    { label: "Work", href: "#work" },
    { label: "Experience", href: "#experience" },
    { label: "Stack", href: "#skills" },
    { label: "About", href: "#about" },
    { label: "Contact", href: "#contact" },
  ],
  hero: {
    tagline:
      "Full-stack engineer. I run a production platform end to end and I'm building AI systems on top of that foundation.",
    availabilityLabel: "Open to AI engineer roles",
    isAvailable: true,
    locationCity: "Bengaluru",
    timeZone: "Asia/Kolkata",
    timeZoneAbbr: "IST",
    interactiveHint: "Click anywhere to fire the repulsor",
  },
  about: {
    statement:
      "I own a production platform end to end. Now I build AI systems on top of it.",
    paragraphs: [
      "I co-founded Mezudion Technologies, a web and digital marketing agency that builds sites and software for small and mid-size businesses across India.",
      "I'm pursuing an MCA at Jain University, after a BCA from Veer Narmad South Gujarat University, and I'm moving my career toward AI engineering.",
    ],
  },
  contact: {
    heading: "Let's talk",
    email: "bakaraniyadivyesh@outlook.com",
    socialLinks: [
      { label: "GitHub", href: "https://github.com/divyesh350" },
      {
        label: "LinkedIn",
        href: "https://www.linkedin.com/in/divyeshbakaraniya",
      },
    ],
  },
  modelCredit: {
    authorName: "LLIypuk",
    authorUrl: "https://sketchfab.com/LLIypuk",
    modelUrl:
      "https://sketchfab.com/3d-models/iron-man-mark-85-8da781aa74024366844b36444c650d69",
    licenseUrl: "http://creativecommons.org/licenses/by/4.0/",
    licenseLabel: "CC BY 4.0",
    modificationNote: "Modified: simplified and re-textured for the web.",
  },
  sections: {
    workHeading: "Selected work",
    experienceHeading: "Experience",
    skillsHeading: "What I build with",
  },
  footerYear: 2026,
};
