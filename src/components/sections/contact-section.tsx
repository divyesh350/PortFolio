"use client";

import { usePersonalInfo } from "@/context/personal-info-context";

export function ContactSection() {
  const { contact } = usePersonalInfo();

  return (
    <section
      id="contact"
      className="flex min-h-[92svh] flex-col justify-center px-(--gutter-x)"
    >
      <h2 className="m-0 font-display text-(length:--text-contact) leading-contact font-black uppercase">
        {contact.heading}
      </h2>
      <a
        href={`mailto:${contact.email}`}
        className="mail my-[5vh] inline-block border-b border-red pb-1 font-display text-(length:--text-mail) font-bold no-underline transition-colors hover:text-red"
      >
        {contact.email}
      </a>
      <div className="links flex gap-7">
        {contact.socialLinks.map((link) => (
          <a
            key={link.href}
            href={link.href}
            className="text-mute no-underline transition-colors hover:text-ink"
            target="_blank"
            rel="noreferrer"
          >
            {link.label}
          </a>
        ))}
      </div>
    </section>
  );
}