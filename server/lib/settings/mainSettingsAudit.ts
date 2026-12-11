/**
 * Describes what a write to the main settings section changed, for the audit
 * log line written by POST /settings/main. Values are reported only for
 * booleans and numbers: strings can hold secrets (the API key lives in main),
 * so a changed string or object is reported by key name alone.
 */
export interface MainSettingsChange {
  key: string;
  from?: boolean | number;
  to?: boolean | number;
}

const isScalar = (value: unknown): value is boolean | number =>
  typeof value === 'boolean' || typeof value === 'number';

export const diffMainSettings = (
  before: object,
  after: object
): MainSettingsChange[] => {
  const previous = before as Record<string, unknown>;
  const next = after as Record<string, unknown>;
  const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
  const changes: MainSettingsChange[] = [];

  for (const key of [...keys].sort()) {
    const from = previous[key];
    const to = next[key];
    if (JSON.stringify(from) === JSON.stringify(to)) {
      continue;
    }
    if (
      (from === undefined || isScalar(from)) &&
      (to === undefined || isScalar(to))
    ) {
      changes.push({
        key,
        from: from as boolean | number,
        to: to as boolean | number,
      });
    } else {
      changes.push({ key });
    }
  }

  return changes;
};
