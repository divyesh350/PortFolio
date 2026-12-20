export interface Message {
  role: "user" | "assistant";
  content: string;
  sources?: string[];
}
export interface RecruiterProfile {
  resume: Record<string, unknown> | null;
  projects: Array<{ title: string; summary: string; techStack: string[] }>;
  experiences: Array<{ role: string; company: string; period: string }>;
  skills: Array<{ title: string; items: string[] }>;
}
export const SUGGESTED_QUESTIONS = [
  "What are Divyesh's key skills?",
  "Tell me about Divyesh's work experience",
  "What projects has Divyesh built?",
  "How can I contact Divyesh?",
] as const;
