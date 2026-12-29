import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// MCP stdio reserves stdout strictly for JSON-RPC frames; all logs go to stderr.
process.env.SCRIBE_LOG_STDERR = '1';

function loadRootEnvSilently(): void {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const envPath = resolve(scriptDir, '../../../../.env');
  if (!existsSync(envPath)) return;

  const content = readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    if (!key || process.env[key] !== undefined) continue;
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

async function main(): Promise<void> {
  loadRootEnvSilently();

  const [
    { StdioServerTransport },
    { prisma },
    { getEnv },
    { authenticateMcpToken },
    { createScribeMcpServer },
  ] = await Promise.all([
    import('@modelcontextprotocol/sdk/server/stdio.js'),
    import('../db/client'),
    import('../config/env'),
    import('../services/mcp-auth-service'),
    import('../mcp/server'),
  ]);

  const rawToken = process.env.SCRIBE_MCP_TOKEN;
  const auth = await authenticateMcpToken(prisma, rawToken);
  if (!auth.ok) {
    process.stderr.write(
      `Plurafold MCP stdio authentication failed (${auth.reason}). Set SCRIBE_MCP_TOKEN to a valid token from Plurafold Settings.\n`,
    );
    await prisma.$disconnect();
    process.exit(1);
  }

  const server = createScribeMcpServer(prisma, auth.actor, {
    appBaseUrl: getEnv().APP_BASE_URL,
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);

  const shutdown = async () => {
    await server.close().catch(() => {});
    await prisma.$disconnect().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err: unknown) => {
  process.stderr.write(
    `Plurafold MCP stdio fatal error: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
