import { describe, expect, it } from 'vitest';
import { prismaLogLevels } from './prisma-log-levels';

describe('prismaLogLevels', () => {
  it('logs nothing through Prisma when stdout is reserved for MCP stdio', () => {
    expect(prismaLogLevels({ SCRIBE_LOG_STDERR: '1', NODE_ENV: 'development' })).toEqual([]);
    expect(prismaLogLevels({ SCRIBE_LOG_STDERR: '1', NODE_ENV: 'production' })).toEqual([]);
  });

  it('logs warnings and errors in development', () => {
    expect(prismaLogLevels({ NODE_ENV: 'development' })).toEqual(['warn', 'error']);
  });

  it('logs only errors elsewhere', () => {
    expect(prismaLogLevels({ NODE_ENV: 'production' })).toEqual(['error']);
    expect(prismaLogLevels({})).toEqual(['error']);
  });
});
