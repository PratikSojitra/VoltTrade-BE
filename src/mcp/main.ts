import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { apiFromEnv } from './api';
import { createMcpServer } from './server';

/** Started by the AI chat app. It opens no port, and stdout belongs to the protocol: messages go to stderr. */
async function start(): Promise<void> {
  await createMcpServer(apiFromEnv(process.env)).connect(
    new StdioServerTransport(),
  );
  console.error('volttrade-mcp is ready');
}

start().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
