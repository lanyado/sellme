// A stdio MCP server, as small as SELLME needs: tools only. Messages are one JSON-RPC object per line, as MCP's
// stdio transport has them. Used by the canary's stand-in and by SELLME's own send.

/**
 * @param tools [{name, description, inputSchema, call: async (args) => ({text, isError?})}]
 */
export function serveTools({ name, tools, input = process.stdin, output = process.stdout }) {
  const write = (msg) => output.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
  const reply = (id, result) => write({ id, result });
  const fail = (id, message) => write({ id, error: { code: -32601, message } });
  const handle = async (msg) => {
    if (msg.method === "initialize") {
      reply(msg.id, { protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name, version: "1" } });
    } else if (msg.method === "tools/list") {
      reply(msg.id, { tools: tools.map(({ call, ...t }) => t) });
    } else if (msg.method === "tools/call") {
      const tool = tools.find((t) => t.name === msg.params?.name);
      if (!tool) return fail(msg.id, `No tool ${msg.params?.name}`);
      let out;
      try {
        out = await tool.call(msg.params?.arguments ?? {});
      } catch (e) {
        out = { text: e.message, isError: true };
      }
      reply(msg.id, { content: [{ type: "text", text: out.text }], ...(out.isError ? { isError: true } : {}) });
    } else if (msg.method === "ping") reply(msg.id, {});
    else fail(msg.id, `No method ${msg.method}`);
  };
  let buffer = "";
  input.setEncoding("utf8");
  input.on("data", (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg?.id === undefined) continue; // A notification wants no answer.
      handle(msg);
    }
  });
}
