/**
 * @file route.ts
 * @description Thin Next.js proxy forwarding `/api/voice/*` requests to FastAPI.
 */

import { createFastApiCatchAllHandlers } from "@/lib/fastapi-bridge";

export const { GET, POST, PATCH, PUT, DELETE } =
  createFastApiCatchAllHandlers("voice");
