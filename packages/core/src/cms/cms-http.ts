import { z } from 'zod';
import { assertPublicHttpUrl } from '../site-context/public-site-context';

/** What error messages call a CMS, and where to fix each kind of refusal. */
export interface CmsWording {
  name: string;
  /** The label of its address field in the site's setup. */
  addressField: string;
  fixByStatus: Record<number, string>;
  /** Another thing to check when it redirects although the address is right. */
  fixRedirect?: string;
}

/** The parts of a response a CMS call needs, so tests can pass a plain object. */
export interface CmsResponse {
  ok: boolean;
  status: number;
  statusText: string;
  headers?: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
}

/** A failed CMS call, worded for the person who has to fix it. */
export class CmsRequestError extends Error {
  readonly status: number | null;
  /** The CMS's own name for the problem, when it gives one. */
  readonly code: string | null;
  /** True when trying again cannot help until somebody changes something. */
  readonly permanent: boolean;

  constructor(
    message: string,
    options: { status?: number; code?: string | null; permanent?: boolean } = {},
  ) {
    super(message);
    this.name = 'CmsRequestError';
    this.status = options.status ?? null;
    this.code = options.code ?? null;
    this.permanent = options.permanent ?? false;
  }
}

/**
 * The network access every CMS call uses unless a test passes its own: only
 * public addresses, and never a redirect, which could lead anywhere with the
 * login attached.
 */
export function createCmsFetch(
  cms: CmsWording,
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
        throw new CmsRequestError(
          `Could not find ${host}. Check the ${cms.addressField} in the site's setup.`,
        );
      }
      throw new CmsRequestError(
        `${host} is a private or local address, and Plurafold only connects to public ones. Set the ${cms.addressField} to an address that works from the internet.`,
        { permanent: true },
      );
    }
    return (options.fetchFn ?? fetch)(url, { ...init, redirect: 'manual' });
  };
}

/**
 * WordPress answers a refused login with a 400 about the filter it guards, and
 * keeps the real reason (401 or 403) inside.
 */
const WrappedRefusalSchema = z.object({
  data: z.object({
    details: z.record(z.object({ data: z.object({ status: z.number() }) })),
  }),
});

function wrappedRefusal(answer: unknown): number | null {
  const parsed = WrappedRefusalSchema.safeParse(answer);
  if (!parsed.success) return null;
  const statuses = Object.values(parsed.data.data.details).map((detail) => detail.data.status);
  return statuses.find((status) => status === 401 || status === 403) ?? null;
}

/** The CMS's own explanation. An HTML error page explains nothing, so it is dropped. */
function errorDetail(body: string): {
  detail: string;
  code: string | null;
  refusal: number | null;
} {
  let detail = body;
  let code: string | null = null;
  let refusal: number | null = null;
  try {
    // Strapi wraps its message in `error`; WordPress puts it at the top.
    const parsed = JSON.parse(body) as {
      code?: unknown;
      message?: unknown;
      error?: { message?: unknown };
    } | null;
    const message = parsed?.error?.message ?? parsed?.message;
    if (typeof message === 'string') detail = message;
    if (typeof parsed?.code === 'string') code = parsed.code;
    refusal = wrappedRefusal(parsed);
    // It names the filter, which says nothing to the person reading it.
    if (refusal) detail = '';
  } catch {
    // Not JSON: use the text as it is.
  }
  return {
    detail: detail.trimStart().startsWith('<') ? '' : detail.trim().slice(0, 240),
    code,
    refusal,
  };
}

/**
 * One call to a CMS, start to finish, as parsed JSON. The time limit covers the
 * body too, so a CMS that answers and then stalls is cut off as well.
 */
export async function requestCms(args: {
  cms: CmsWording;
  /** Names the call in error messages, e.g. "Strapi publish". */
  action: string;
  /** The whole Authorization header. */
  authorization: string;
  timeoutMs: number;
  send: (init: {
    headers: Record<string, string>;
    redirect: 'manual';
    signal: AbortSignal;
  }) => Promise<CmsResponse>;
}): Promise<unknown> {
  const { cms, action, timeoutMs } = args;
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await args.send({
      headers: { Authorization: args.authorization, Accept: 'application/json' },
      redirect: 'manual',
      signal,
    });

    if (response.status >= 300 && response.status < 400) {
      throw new CmsRequestError(
        `${action} failed: the address redirects somewhere else. Put the final address, usually the https one, in the ${cms.addressField}.${cms.fixRedirect ?? ''}`,
        { status: response.status, permanent: true },
      );
    }
    if (!response.ok) {
      const { detail, code, refusal } = errorDetail(await response.text());
      const status = refusal ?? response.status;
      const label = refusal ? `${refusal}` : `${status} ${response.statusText}`.trim();
      throw new CmsRequestError(
        `${action} failed (${label})${detail ? `: ${detail}` : '.'}${cms.fixByStatus[status] ?? ''}`,
        {
          status,
          code,
          // The CMS understood and said no; only these three can pass by waiting.
          permanent: status >= 400 && status < 500 && ![408, 425, 429].includes(status),
        },
      );
    }

    return await response.json();
  } catch (e) {
    if (e instanceof CmsRequestError) throw e;
    if (signal.aborted) throw new CmsRequestError(`${action} timed out after ${timeoutMs}ms.`);
    if (e instanceof SyntaxError) {
      // A web page instead of JSON: this address is not the CMS's API.
      throw new CmsRequestError(
        `${action} got an answer that is not from ${cms.name}. Check the ${cms.addressField} in the site's setup.`,
        { permanent: true },
      );
    }
    // Node reports every network failure as "fetch failed"; the cause says why.
    const cause = e instanceof Error && e.cause instanceof Error ? e.cause : e;
    throw new CmsRequestError(
      `${action} failed: could not reach ${cms.name} (${cause instanceof Error ? cause.message : 'unknown error'}).`,
    );
  }
}
