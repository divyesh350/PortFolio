/**
 * @file button.tsx
 * @description Accessible button primitive styled with Command Deck v9 hairline and
 *              high-contrast `#ececea` primary action tokens, backward-compatible with legacy callers.
 */

import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import type { ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/cn";

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-md border text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cd-signal,#f5a524)] disabled:pointer-events-none disabled:opacity-45 cursor-pointer",
  {
    variants: {
      variant: {
        default:
          "border-[var(--cd-line-strong,#2e2e33)] bg-[var(--cd-surface,#111113)] text-[var(--cd-text,#e9e9e7)] hover:border-[var(--cd-muted,#9b9ba3)] hover:bg-[var(--cd-surface-2,#17171b)]",
        primary:
          "border-transparent bg-[var(--cd-btn-bg,#ececea)] text-[var(--cd-btn-ink,#0b0b0c)] hover:bg-white",
        signal:
          "border-[var(--cd-signal,#f5a524)]/40 bg-[var(--cd-signal,#f5a524)]/12 text-[var(--cd-signal,#f5a524)] hover:bg-[var(--cd-signal,#f5a524)]/20",
        outline:
          "border-[var(--cd-line,#222226)] bg-transparent text-[var(--cd-text,#e9e9e7)] hover:border-[var(--cd-line-strong,#2e2e33)] hover:bg-[var(--cd-surface,#111113)]",
        danger:
          "border-[var(--cd-bad,#f87171)]/40 bg-[var(--cd-bad,#f87171)]/12 text-[var(--cd-bad,#f87171)] hover:bg-[var(--cd-bad,#f87171)]/20",
        ghost:
          "border-transparent bg-transparent text-[var(--cd-muted,#9b9ba3)] hover:bg-[var(--cd-surface,#111113)] hover:text-[var(--cd-text,#e9e9e7)]",
      },
      size: {
        default: "min-h-9 px-3.5 py-1.5",
        sm: "h-7.5 px-2.5 text-xs",
        lg: "min-h-10 px-5 text-sm",
        icon: "h-8 w-8 p-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends
    ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: ButtonProps) {
  const Comp = asChild ? Slot : "button";
  return (
    <Comp
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}
