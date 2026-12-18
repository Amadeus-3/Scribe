const CLIENT_LINK = /((?:\/|%2F)client(?:\/|%2F))[\w-]{20,}/gi;

/**
 * Remove the secret of client approval links from an error report, in place.
 * The whole link is the credential, and a report carries page addresses in many
 * spots, so this rewrites every string in it. Reports can refer to themselves,
 * hence `seen`. No imports: it runs in the browser, server and edge runtimes.
 */
export function scrubClientLinks<T extends object>(event: T, seen = new WeakSet<object>()): T {
  seen.add(event);
  const record = event as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const value = record[key];
    if (typeof value === 'string') {
      const clean = value.replace(CLIENT_LINK, '$1[secret]');
      if (clean !== value) record[key] = clean;
    } else if (typeof value === 'object' && value !== null && !seen.has(value)) {
      // Live SDK objects, never sent and not ours to change.
      if (key !== 'sdkProcessingMetadata') scrubClientLinks(value, seen);
    }
  }
  return event;
}
