/**
 * @file types.ts
 * @description Assignment and event shapes shared by the apply playbooks.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

export interface ApplyAssignment {
  id: string;
  site: string;
  sourceUrl: string;
  allowedHosts: string[];
  answers: Record<string, string>;
  unknownQuestions: string[];
}

export interface PlaybookEvent {
  status: string;
  step: string;
  errorKind?: string;
  screenshotBase64?: string;
  liveURL?: string;
  fieldSummary?: Record<string, unknown>;
}

export interface PlaybookHooks {
  profileName: string | null;
  resumePath: string | null;
  report(event: PlaybookEvent): Promise<void>;
  waitFor(commands: string[]): Promise<string>;
}
