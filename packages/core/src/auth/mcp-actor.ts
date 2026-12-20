import type { Actor } from './authorize';

/**
 * Narrow actor wrapper for authenticated MCP clients (Claude, ChatGPT).
 *
 * Even when backed by an ADMIN user's Bearer/OAuth token, an MCP actor is NOT a
 * dashboard human session: it cannot approve or publish articles, revive
 * REJECTED articles, or silently reopen APPROVED/PUBLISHED articles without an
 * explicit override flag.
 */
export interface McpActor extends Actor {
  readonly via: 'mcp';
  readonly mcpTokenId: string;
}

export function isMcpActor(actor: Actor): actor is McpActor {
  return 'via' in actor && (actor as { via?: unknown }).via === 'mcp';
}

export function asMcpActor(actor: Actor, mcpTokenId = 'mcp'): McpActor {
  if (isMcpActor(actor)) return actor;
  return {
    id: actor.id,
    role: actor.role,
    organizationId: actor.organizationId,
    via: 'mcp',
    mcpTokenId,
  };
}
