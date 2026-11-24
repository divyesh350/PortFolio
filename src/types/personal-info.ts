export interface PersonalIdentity {
  brandMark: string;
  firstName: string;
  lastName: string;
  fullName: string;
  roleTitle: string;
  metaDescription: string;
}

export interface NavigationItem {
  label: string;
  href: string;
  hideOnMobile?: boolean;
}

export interface HeroInfo {
  tagline: string;
  availabilityLabel: string;
  isAvailable: boolean;
  locationCity: string;
  timeZone: string;
  timeZoneAbbr: string;
  interactiveHint: string;
}

export interface AboutInfo {
  statement: string;
  paragraphs: string[];
}

export interface SocialLink {
  label: string;
  href: string;
}

export interface ContactInfo {
  heading: string;
  email: string;
  socialLinks: SocialLink[];
}

export interface ModelCreditInfo {
  authorName: string;
  authorUrl: string;
  modelUrl: string;
  licenseUrl: string;
  licenseLabel: string;
  modificationNote: string;
}

export interface SectionCopy {
  workHeading: string;
  experienceHeading: string;
  skillsHeading: string;
}

export interface PersonalInfo {
  identity: PersonalIdentity;
  navigation: NavigationItem[];
  hero: HeroInfo;
  about: AboutInfo;
  contact: ContactInfo;
  modelCredit: ModelCreditInfo;
  sections: SectionCopy;
  footerYear: number;
}
