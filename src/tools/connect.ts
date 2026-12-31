import { z } from "zod";
import { server } from "../server.js";
import { sessionManager } from "../session-manager.js";
import { loadProfile, profileName } from "../profiles.js";

/** Text content result for MCP tool responses. */
function textResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

/** Error result for MCP tool responses (reported to the caller, not thrown). */
function errorResult(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
}

const nonBlank = (label: string) =>
  z
    .string()
    .min(1, `${label} must not be empty`)
    .refine((s) => s.trim().length > 0, `${label} must not be blank`);

const connectInput = z.object({
  profile: profileName.describe("Name of a locally configured SSH profile"),
}).strict();

/** Raw shape for ssh_disconnect. */
export const disconnectInputShape = {
  sessionId: nonBlank("sessionId"),
};

/**
 * Register the SSH connection management tools on the shared MCP server.
 * Safe to call more than once: already-registered tools are skipped.
 */
let registered = false;
export function registerConnectTools(): void {
  if (registered) return;
  registered = true;

  server.registerTool(
    "ssh_connect",
    {
      description: "Open an SSH connection using a locally configured profile. Returns a sessionId.",
      inputSchema: connectInput,
    },
    async ({ profile }) => {
      try {
        const sessionId = await sessionManager.connect(await loadProfile(profile));
        return textResult({ sessionId, message: `Connected using profile ${profile}` });
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : "SSH connection failed.");
      }
    },
  );

  server.tool(
    "ssh_disconnect",
    "Close an SSH session and any shells attached to it.",
    disconnectInputShape,
    async ({ sessionId }) => {
      try {
        await sessionManager.disconnect(sessionId);
        return textResult({
          sessionId,
          message: `Disconnected session ${sessionId}`,
        });
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    "ssh_list_sessions",
    "List currently active SSH sessions.",
    {},
    async () => {
      const sessions = sessionManager.listSessions().map((s) => ({
        sessionId: s.id,
        host: s.host,
        username: s.username,
        connectedAt: s.connectedAt.toISOString(),
      }));
      return textResult({ count: sessions.length, sessions });
    },
  );
}

registerConnectTools();
