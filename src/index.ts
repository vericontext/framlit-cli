#!/usr/bin/env node
/**
 * Backward-compatible entry point.
 * Delegates to the MCP server.
 */

import { startMcpServer } from './mcp/server.js';

startMcpServer().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
