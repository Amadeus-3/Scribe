import pino, { type DestinationStream, type Logger, type LoggerOptions } from 'pino';

/**
 * Structured JSON logging with secret redaction (Spec §10.1.3, §11).
 *
 * Secrets must never appear in logs. The redaction path list below masks the
 * obvious credential-bearing fields; the security test suite asserts secrets
 * never leak. Extend this list whenever a new secret-bearing field is added.
 */
export const REDACT_PATHS: string[] = [
  'password',
  '*.password',
  'passwordHash',
  '*.passwordHash',
  'currentPassword',
  '*.currentPassword',
  'newPassword',
  '*.newPassword',
  'token',
  '*.token',
  'accessToken',
  '*.accessToken',
  'refreshToken',
  '*.refreshToken',
  'authorization',
  '*.authorization',
  'headers.authorization',
  'req.headers.authorization',
  'cookie',
  '*.cookie',
  'headers.cookie',
  'apiKey',
  '*.apiKey',
  'secret',
  '*.secret',
  // Named environment secrets
  'OPENROUTER_API_KEY',
  'GEMINI_API_KEY',
  'ANTHROPIC_API_KEY',
  'ELEVENLABS_API_KEY',
  'OPENAI_API_KEY',
  'AUTH_SECRET',
  'AUTH_GOOGLE_SECRET',
  'ENCRYPTION_KEY',
  'INNGEST_SIGNING_KEY',
  'INNGEST_EVENT_KEY',
  'EMAIL_SERVER',
  'SETUP_TOKEN',
  // Dashboard SMTP config (the URL carries the password)
  'serverUrl',
  '*.serverUrl',
  'GSC_SERVICE_ACCOUNT_JSON',
  // Domain secrets
  'cmsCredentials',
  '*.cmsCredentials',
  'credentialsEnc',
  '*.credentialsEnc',
  'cmsCredentialsEnc',
  '*.cmsCredentialsEnc',
  'applicationPassword',
  '*.applicationPassword',
  'apiToken',
  '*.apiToken',
  // MCP & OAuth secrets
  'mcpToken',
  '*.mcpToken',
  'access_token',
  '*.access_token',
  'code_verifier',
  '*.code_verifier',
  'client_secret',
  '*.client_secret',
  // Service-account key material
  'private_key',
  '*.private_key',
  'client_email',
  '*.client_email',
  // Storage & TTS secrets
  'S3_SECRET_ACCESS_KEY',
  'TTS_API_KEY',
  'ELEVENLABS_API_KEY',
  'OPENAI_API_KEY',
  'secretAccessKey',
  '*.secretAccessKey',
];

/**
 * Strip query strings and fragments before logging any storage or presigned URL
 * so `X-Amz-Signature` and temporary credentials can never enter logs.
 */
export function stripUrlQuery(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return rawUrl.split(/[?#]/, 1)[0] ?? rawUrl;
  }
}

export interface CreateLoggerOptions {
  service?: string;
  level?: string;
  /** When provided, logs are written here and the dev pretty-transport is skipped. */
  destination?: DestinationStream;
}

export function createLogger(opts: CreateLoggerOptions = {}): Logger {
  const isDev = process.env.NODE_ENV === 'development';
  const forceStderr = process.env.SCRIBE_LOG_STDERR === '1';
  const level =
    opts.level ??
    process.env.LOG_LEVEL ??
    (process.env.NODE_ENV === 'production' ? 'info' : 'debug');

  const destination = opts.destination ?? (forceStderr ? pino.destination(2) : undefined);

  const options: LoggerOptions = {
    level,
    base: opts.service ? { service: opts.service } : undefined,
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    // Pretty output only in interactive dev, and never when piping to a custom
    // destination or stderr (MCP stdio reserves stdout strictly for JSON-RPC).
    ...(isDev && !destination
      ? {
          transport: {
            target: 'pino-pretty',
            options: { colorize: true, translateTime: 'SYS:standard', ignore: 'pid,hostname' },
          },
        }
      : {}),
  };

  return destination ? pino(options, destination) : pino(options);
}

/** Default application logger. */
export const logger = createLogger({ service: 'scribe' });
