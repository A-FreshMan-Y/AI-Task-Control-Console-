#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerTaskConsoleTools } from "./tools.js";

const server = new McpServer({
  name: "ai-task-control-console",
  version: "0.1.0",
});

registerTaskConsoleTools(server);

const transport = new StdioServerTransport();
await server.connect(transport);
