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
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-md border text-compact font-medium transition-[color,background-color,border-color,opacity] focus-visible:ring-2 focus-visible:ring-cd-signal focus-visible:outline-hidden active:opacity-80 disabled:pointer-events-none disabled:opacity-45",
  {
    variants: {
      variant: {
        default:
          "border-cd-line-strong bg-cd-surface text-cd-text hover:border-cd-muted hover:bg-cd-surface-2",
        primary:
          "border-transparent bg-cd-btn-bg text-cd-btn-ink hover:bg-white",
        signal:
          "border-cd-line-strong bg-cd-surface-2 text-cd-text hover:bg-cd-btn-bg/15",
        outline:
          "border-cd-line bg-transparent text-cd-text hover:border-cd-line-strong hover:bg-cd-surface",
        danger: "border-cd-bad/40 bg-cd-bad/12 text-cd-bad hover:bg-cd-bad/20",
        ghost:
          "border-transparent bg-transparent text-cd-muted hover:bg-cd-surface hover:text-cd-text",
      },
      size: {
        default: "min-h-9 px-3.5 py-1.5",
        sm: "h-7.5 px-2.5 text-xs",
        lg: "min-h-10 px-5 text-sm",
        icon: "size-8 p-0",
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
