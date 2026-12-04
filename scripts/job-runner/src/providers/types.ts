/**
 * @file types.ts
 * @description Browser handle used by the VM worker. Live URL minting is optional
 *              because local Chromium has no Browserless viewer.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import type { Page } from "playwright-core";

export interface LiveUrlMint {
  liveURL: string;
  liveURLId: string;
}

export interface BrowserHandle {
  page: Page;
  screenshot(): Promise<Buffer>;
  mintLiveUrl(input: {
    interactable: boolean;
    timeoutMs: number;
    instructions?: string;
  }): Promise<LiveUrlMint | null>;
  closeLiveUrl(liveURLId: string): Promise<void>;
  saveProfile(name: string): Promise<void>;
  close(): Promise<void>;
}

export interface ConnectInput {
  token?: string | null;
  region?: string;
  proxy?: string | null;
  profileName?: string | null;
  timeoutMs: number;
  profileDir: string;
}
