import { revalidatePath, revalidateTag, updateTag } from "next/cache";

/** Invalidate portfolio caches after admin writes (Server Actions). */
export function refreshPortfolioFromAction() {
  updateTag("projects");
  updateTag("skills");
  updateTag("experience");
  updateTag("resume");
  revalidatePath("/");
}

/** Invalidate portfolio caches from Route Handlers. */
export function refreshPortfolioFromRoute() {
  revalidateTag("projects", "max");
  revalidateTag("skills", "max");
  revalidateTag("experience", "max");
  revalidateTag("resume", "max");
  revalidatePath("/");
}
