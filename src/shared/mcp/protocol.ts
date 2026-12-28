// The Model Context Protocol (MCP) server side: JSON-RPC 2.0 messages for initialize, tools/list,
// tools/call and ping. Transport-free, so it can be tested without a connection. See docs/CLAUDE-DESKTOP.md.
import { isToolName, toolDefs, type ToolName, type ToolResult } from './tools';

export const SUPPORTED_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

export const INSTRUCTIONS =
  'Super Ontology is a desktop app for exploring data with charts, dashboards and graphs. Call get_project first to see the tables, ' +
  'columns and worksheets. Use query_data to answer questions with numbers, create_chart to show them in the app, and screenshot to ' +
  'see the result. Every change shows in the app and can be undone.';

type Id = string | number;

export interface RpcRequest {
  jsonrpc: '2.0';
  id?: Id | null;
  method: string;
  params?: Record<string, unknown>;
}

export type RpcResponse = { jsonrpc: '2.0'; id: Id | null } & ({ result: unknown } | { error: { code: number; message: string } });

export const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

export function rpcError(id: Id | null, code: number, message: string): RpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

export interface McpServerOptions {
  version: string;
  /** Runs a tool. Throwing is reported to the client as a failed tool call. */
  callTool: (name: ToolName, args: Record<string, unknown>) => Promise<ToolResult>;
}

/**
 * Answers one message. Returns null for notifications, which get no answer. A session does not need
 * `initialize` first, so a client whose connection to the app was restarted carries on.
 */
export async function handleMessage(msg: unknown, opts: McpServerOptions): Promise<RpcResponse | null> {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return rpcError(null, INVALID_REQUEST, 'Expected a JSON-RPC message object');
  const req = msg as Partial<RpcRequest>;
  const id = req.id === undefined ? undefined : req.id;
  if (typeof req.method !== 'string') {
    // A response from the client (we send no requests) or something malformed.
    return id === undefined || 'result' in req || 'error' in req ? null : rpcError(id, INVALID_REQUEST, 'Missing method');
  }
  if (id === undefined || id === null) return null; // A notification, such as notifications/initialized.
  const ok = (result: unknown): RpcResponse => ({ jsonrpc: '2.0', id, result });
  const params = req.params && typeof req.params === 'object' ? req.params : {};
  switch (req.method) {
    case 'initialize': {
      const asked = typeof params['protocolVersion'] === 'string' ? (params['protocolVersion'] as string) : '';
      return ok({
        protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'super-ontology', title: 'Super Ontology', version: opts.version },
        instructions: INSTRUCTIONS
      });
    }
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: toolDefs() });
    case 'tools/call': {
      const name = params['name'];
      if (typeof name !== 'string' || !isToolName(name)) return rpcError(id, INVALID_PARAMS, `Unknown tool: ${String(name)}`);
      const args = params['arguments'];
      try {
        return ok(await opts.callTool(name, args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : {}));
      } catch (e) {
        return ok({ content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true } satisfies ToolResult);
      }
    }
    case 'resources/list':
      return ok({ resources: [] });
    case 'prompts/list':
      return ok({ prompts: [] });
    default:
      return rpcError(id, METHOD_NOT_FOUND, `Method not found: ${req.method}`);
  }
}

/**
 * Splits a stream of newline-delimited JSON into messages. Feed it chunks as they arrive; it calls
 * `onMessage` with each parsed message, or `onError` with the text of a line that is not JSON.
 */
export class LineReader {
  private buf = '';
  constructor(
    private readonly onMessage: (msg: unknown) => void,
    private readonly onError: (line: string) => void,
    private readonly maxLine = 32 * 1024 * 1024
  ) {}

  push(chunk: string): void {
    this.buf += chunk;
    let nl: number;
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl).replace(/\r$/, '');
      this.buf = this.buf.slice(nl + 1);
      if (!line.trim()) continue;
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        this.onError(line);
        continue;
      }
      this.onMessage(msg);
    }
    if (this.buf.length > this.maxLine) {
      this.onError(this.buf.slice(0, 200));
      this.buf = '';
    }
  }
}
