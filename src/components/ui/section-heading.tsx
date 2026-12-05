import { cn } from "@/lib/cn";

interface SectionHeadingProps {
  children: React.ReactNode;
  className?: string;
  as?: "h1" | "h2" | "h3";
}

export function SectionHeading({
  children,
  className,
  as: Tag = "h2",
}: SectionHeadingProps) {
  return (
    <Tag
      className={cn(
        "leading-display-tight font-display text-(length:--text-section) font-black uppercase",
        className,
      )}
    >
      {children}
    </Tag>
  );
}
