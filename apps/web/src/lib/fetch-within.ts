/**
 * A fetch whose requests, however many, all end within `ms` of now. For work
 * that makes several requests while somebody waits for the page.
 */
export function fetchWithin(ms: number): typeof fetch {
  const deadline = AbortSignal.timeout(ms);
  return (input, init) =>
    fetch(input, {
      ...init,
      signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline,
    });
}
