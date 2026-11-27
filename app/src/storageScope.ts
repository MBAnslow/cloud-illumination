/**
 * localStorage and IndexedDB are shared by every site on localhost.
 * This checkout keeps its own keys so another cloud project cannot
 * load these settings or be overwritten by them.
 */
export const STORAGE_SCOPE = "cloud-illumination";

export function scopedStorageKey(key: string): string {
  return `${STORAGE_SCOPE}:${key}`;
}

export function scopedDbName(name: string): string {
  return `${STORAGE_SCOPE}:${name}`;
}

const SCOPE_LINE = /^# storage-scope:\s*(\S+)\s*$/m;

/** A config counts only when it is stamped for this checkout. */
export function yamlBelongsToThisProject(text: string): boolean {
  const match = SCOPE_LINE.exec(text);
  return match?.[1] === STORAGE_SCOPE;
}
