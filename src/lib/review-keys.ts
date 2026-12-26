export const reviewKeys = {
  draft: (scope: string, id: string) =>
    ["jarvis", scope, "proposal", id] as const,
  record: (scope: string, entity: string, id: string) =>
    ["jarvis", scope, "record", entity, id] as const,
};

export interface DraftStamp {
  id: string;
  revision: number;
  editSeq: number;
}

export function mayApplySuggestion(
  request: DraftStamp,
  current: DraftStamp,
  dirty: boolean,
): boolean {
  return (
    !dirty &&
    request.id === current.id &&
    request.revision === current.revision &&
    request.editSeq === current.editSeq
  );
}
