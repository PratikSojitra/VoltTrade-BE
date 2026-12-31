import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { apiFromEnv, modeFromEnv } from './api';
import { createMcpServer } from './server';

/** Started by the AI chat app. It opens no port, and stdout belongs to the protocol: messages go to stderr. */
async function start(): Promise<void> {
  const mode = modeFromEnv(process.env);
  await createMcpServer(apiFromEnv(process.env), mode).connect(
    new StdioServerTransport(),
  );
  console.error(`volttrade-mcp is ready (${mode})`);
}

start().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
