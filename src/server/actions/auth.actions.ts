"use server";

import { redirect } from "next/navigation";

import { checkDistributedRateLimit } from "@/server/auth/rate-limit";
import { verifyPasswordConstantTime } from "@/server/auth/password";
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
  const rateKey = `login:${ip}:${parsed.data.email.toLowerCase()}`;
  const rate = await checkDistributedRateLimit(rateKey);

  if (!rate.allowed) {
    return {
      success: false,
      message: "Too many login attempts. Try again later.",
    };
  }

  const admin = await findAdminByEmail(parsed.data.email);
  const valid = await verifyPasswordConstantTime(
    parsed.data.password,
    admin?.passwordHash,
  );

  if (!admin || !valid) {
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
