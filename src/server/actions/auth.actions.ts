"use server";

import { redirect } from "next/navigation";

import { checkRateLimit } from "@/server/auth/rate-limit";
import { verifyPassword } from "@/server/auth/password";
import {
  createSessionToken,
  setSessionCookie,
  clearSessionCookie,
} from "@/server/auth/session";
import { findAdminByEmail } from "@/server/repositories/admin-user.repository";
import { loginSchema } from "@/server/validators/auth.schema";

export interface AuthActionResult {
  success: boolean;
  message?: string;
}

export async function loginAction(
  _prev: AuthActionResult | null,
  formData: FormData,
): Promise<AuthActionResult> {
  const parsed = loginSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });

  if (!parsed.success) {
    return { success: false, message: "Invalid email or password" };
  }

  const ip = (formData.get("ip") as string | null) ?? "unknown";
  const rateKey = `${ip}:${parsed.data.email}`;
  const rate = checkRateLimit(rateKey);

  if (!rate.allowed) {
    return {
      success: false,
      message: "Too many login attempts. Try again later.",
    };
  }

  const admin = await findAdminByEmail(parsed.data.email);

  if (!admin) {
    return { success: false, message: "Invalid email or password" };
  }

  const valid = await verifyPassword(parsed.data.password, admin.passwordHash);

  if (!valid) {
    return { success: false, message: "Invalid email or password" };
  }

  const token = await createSessionToken({
    sub: admin.id,
    email: admin.email,
    name: admin.name,
  });

  await setSessionCookie(token);

  redirect("/admin");
}

export async function logoutAction(): Promise<void> {
  await clearSessionCookie();
  redirect("/admin/login");
}
