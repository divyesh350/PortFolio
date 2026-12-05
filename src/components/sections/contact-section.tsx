"use client";

import { usePersonalInfo } from "@/context/personal-info-context";

export function ContactSection({ hasResume = false }: { hasResume?: boolean }) {
  const { contact } = usePersonalInfo();

  return (
    <section
      id="contact"
      className="flex min-h-[75svh] flex-col justify-center px-(--gutter-x) py-16 md:min-h-[92svh] md:py-0"
    >
      <h2 className="leading-contact m-0 font-display text-(length:--text-contact) font-black uppercase">
        {contact.heading}
      </h2>
      <a
        href={`mailto:${contact.email}`}
        className="mail my-6 inline-block max-w-full border-b border-red pb-1 font-display text-(length:--text-mail) font-bold break-all no-underline transition-colors hover:text-red sm:break-normal md:my-[5vh]"
      >
        {contact.email}
      </a>
      <div className="links flex flex-wrap gap-x-6 gap-y-2">
        {contact.socialLinks.map((link) => (
          <a
            key={link.href}
            href={link.href}
            className="inline-flex min-h-11 items-center text-mute no-underline transition-colors hover:text-ink"
            target="_blank"
            rel="noreferrer"
          >
            {link.label}
          </a>
        ))}
        {hasResume ? (
          <a
            href="/api/resume"
            download="Divyesh-Bakaraniya-Resume.pdf"
            className="inline-flex min-h-11 items-center gap-2 border-b border-gold/60 font-medium text-ink no-underline transition-colors hover:border-red hover:text-red"
          >
            <span>Download Resume</span>
            <span aria-hidden="true" className="text-red">
              ↓
            </span>
          </a>
        ) : null}
      </div>
    </section>
  );
}
