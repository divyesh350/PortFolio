import { getPrisma } from "@/server/db/prisma";

export async function findAdminByEmail(email: string) {
  return getPrisma().adminUser.findUnique({ where: { email } });
}

export async function findAdminById(id: string) {
  return getPrisma().adminUser.findUnique({ where: { id } });
}
