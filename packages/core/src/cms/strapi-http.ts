import { assertPublicHttpUrl } from '../site-context/public-site-context';

/** The parts of a response a Strapi call needs, so tests can pass a plain object. */
interface StrapiResponse {
  ok: boolean;
  status: number;
  statusText: string;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

/** A failed Strapi call, worded for the person who has to fix it. */
export class StrapiRequestError extends Error {
  readonly status: number | null;
  /** True when trying again cannot help until somebody changes something. */
  readonly permanent: boolean;

  constructor(message: string, options: { status?: number; permanent?: boolean } = {}) {
    super(message);
    this.name = 'StrapiRequestError';
    this.status = options.status ?? null;
    this.permanent = options.permanent ?? false;
  }
}

/**
 * The network access every Strapi call uses unless a test passes its own: only
 * public addresses, and never a redirect, which could lead anywhere with the
 * API token attached.
 */
export function createStrapiFetch(
  options: {
    resolveHost?: Parameters<typeof assertPublicHttpUrl>[1];
    fetchFn?: typeof fetch;
  } = {},
): (url: string, init?: RequestInit) => Promise<Response> {
  return async (url, init) => {
    const { host } = new URL(url);
    try {
      await assertPublicHttpUrl(url, options.resolveHost);
    } catch (e) {
      // A lookup failure carries a system code (ENOTFOUND, EAI_AGAIN); the
      // guard's own refusals do not.
      if (e instanceof Error && 'code' in e) {
        throw new StrapiRequestError(
          `Could not find ${host}. Check the Strapi API URL in the site's setup.`,
        );
      }
      throw new StrapiRequestError(
        `${host} is a private or local address, and Scribe only connects to public ones. Set the Strapi API URL to an address that works from the internet.`,
        { permanent: true },
      );
    }
    return (options.fetchFn ?? fetch)(url, { ...init, redirect: 'manual' });
  };
}

export const strapiFetch = createStrapiFetch();

const FIX_BY_STATUS: Record<number, string> = {
  401: " Check the API token in the site's setup.",
  403: ' The API token is not allowed to do this. Change its permissions in Strapi.',
  404: " Check the Strapi API URL and the collection API ID in the site's setup.",
};

/** Strapi's own explanation. An HTML error page explains nothing, so it is dropped. */
function errorDetail(body: string): string {
  let detail = body;
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown } } | null;
    if (typeof parsed?.error?.message === 'string') detail = parsed.error.message;
  } catch {
    // Not JSON: use the text as it is.
  }
  return detail.trimStart().startsWith('<') ? '' : detail.trim().slice(0, 240);
}

/**
 * One call to Strapi, start to finish, as parsed JSON. The time limit covers the
 * body too, so a CMS that answers and then stalls is cut off as well.
 */
export async function requestStrapi(args: {
  /** Names the call in error messages, e.g. "Strapi publish". */
  action: string;
  apiToken: string;
  timeoutMs: number;
  send: (init: {
    headers: Record<string, string>;
    redirect: 'manual';
    signal: AbortSignal;
  }) => Promise<StrapiResponse>;
}): Promise<unknown> {
  const { action, timeoutMs } = args;
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await args.send({
      headers: { Authorization: `bearer ${args.apiToken}`, Accept: 'application/json' },
      redirect: 'manual',
      signal,
    });

    const { status } = response;
    if (status >= 300 && status < 400) {
      throw new StrapiRequestError(
        `${action} failed: the address redirects somewhere else. Put the final address, usually the https one, in the Strapi API URL.`,
        { status, permanent: true },
      );
    }
    if (!response.ok) {
      const detail = errorDetail(await response.text());
      throw new StrapiRequestError(
        `${action} failed (${`${status} ${response.statusText}`.trim()})${detail ? `: ${detail}` : '.'}${FIX_BY_STATUS[status] ?? ''}`,
        {
          status,
          // Strapi understood and said no; only these three can pass by waiting.
          permanent: status >= 400 && status < 500 && ![408, 425, 429].includes(status),
        },
      );
    }

    return await response.json();
  } catch (e) {
    if (e instanceof StrapiRequestError) throw e;
    if (signal.aborted) throw new StrapiRequestError(`${action} timed out after ${timeoutMs}ms.`);
    if (e instanceof SyntaxError) {
      // A web page instead of JSON: this address is not Strapi's API.
      throw new StrapiRequestError(
        `${action} got an answer that is not from Strapi. Check the Strapi API URL in the site's setup.`,
        { permanent: true },
      );
    }
    // Node reports every network failure as "fetch failed"; the cause says why.
    const cause = e instanceof Error && e.cause instanceof Error ? e.cause : e;
    throw new StrapiRequestError(
      `${action} failed: could not reach Strapi (${cause instanceof Error ? cause.message : 'unknown error'}).`,
    );
  }
}
