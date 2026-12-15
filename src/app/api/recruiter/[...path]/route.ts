import { createFastApiCatchAllHandlers } from "@/lib/fastapi-bridge";

export const { GET, POST, PATCH, PUT, DELETE } =
  createFastApiCatchAllHandlers("recruiter");
