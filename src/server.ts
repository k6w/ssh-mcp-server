import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

/**
 * The MCP server instance. Tools are registered on this object by later modules.
 */
export const server = new McpServer({
  name: "ssh-mcp-server",
  version: "0.1.0",
});
