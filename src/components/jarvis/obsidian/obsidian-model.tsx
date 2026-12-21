export interface Note {
  id: string;
  relativePath: string;
  folder: string;
  title: string;
  tags: string[];
  wikilinks?: string[];
  isPublic?: boolean;
  chunkCount?: number;
  lastIndexedAt: string;
}
export interface NoteDetail extends Note {
  content: string | null;
}
export interface LifeProject {
  id: string;
  title: string;
}
