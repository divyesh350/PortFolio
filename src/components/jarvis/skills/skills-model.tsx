export interface Skill {
  id: string;
  slug: string;
  name: string;
  description: string;
  category: string;
  vaultPath?: string;
  isPinnedToDeck: boolean;
  lifecycleStage: string;
  lastRunAt: string | null;
  lastRunStatus: string | null;
}
