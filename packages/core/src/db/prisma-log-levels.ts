import type { Prisma } from '@prisma/client';

/**
 * Which levels Prisma's built-in logger prints. That logger writes to stdout,
 * which breaks MCP stdio: stdout carries only JSON-RPC frames there, and a
 * stray line (such as a code-frame line number) makes the client drop the
 * connection with a parse error. In that mode Prisma errors are still thrown,
 * and the stdio entrypoint reports them on stderr.
 */
export function prismaLogLevels(env: {
  NODE_ENV?: string;
  SCRIBE_LOG_STDERR?: string;
}): Prisma.LogLevel[] {
  if (env.SCRIBE_LOG_STDERR === '1') return [];
  return env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'];
}
