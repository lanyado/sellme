#!/usr/bin/env node
// Checks that every recruiter agent in the catalog still answers at the address SELLME sends people to. It runs in
// CI once a day (.github/workflows/agents.yml), never on a user's machine: SELLME itself makes no network calls.
// When one is down, the fix is one line in lib/catalog.js: `paused: "why"`, shipped in the next release.
import { fileURLToPath } from "node:url";
import { CATALOG } from "../lib/catalog.js";

const TIMEOUT_MS = 20_000;

/**
 * What a response says about a site. A sign-in wall or a bot check (401, 403, 429) means it's there but won't talk
 * to a script, so that's not a failure. An MCP server answers a plain page request with 400 or 406. @returns "ok" | "blocked" | "down"
 */
export function classify({ status, error, what }) {
  if (error) return "down";
  if (status >= 200 && status < 400) return "ok";
  if ([401, 403, 405, 429].includes(status)) return "blocked";
  if (what === "server" && [400, 406].includes(status)) return "blocked";
  return "down";
}

/** Every address to check: each agent's sign-in page, and its own server if it has one. */
export function targets(catalog = CATALOG) {
  return Object.values(catalog)
    .filter((e) => !e.paused)
    .flatMap((e) => [{ agent: e.name, what: "page", url: e.signin }, ...(e.mcp?.url ? [{ agent: e.name, what: "server", url: e.mcp.url }] : [])]);
}

async function look(url, fetchFn) {
  try {
    const res = await fetchFn(url, { redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "user-agent": "agent-catalog-check" } });
    return { status: res.status };
  } catch (err) {
    return { error: err.cause?.code ?? err.name ?? "failed" };
  }
}

/** @returns [{agent, what, url, result, status?, error?}] a site that fails once is tried again, so one blip isn't an alarm */
export async function checkAll({ catalog = CATALOG, fetchFn = fetch } = {}) {
  return Promise.all(
    targets(catalog).map(async (t) => {
      let seen = await look(t.url, fetchFn);
      if (classify({ ...t, ...seen }) === "down") seen = await look(t.url, fetchFn);
      return { ...t, ...seen, result: classify({ ...t, ...seen }) };
    }),
  );
}

export function report(rows) {
  const down = rows.filter((r) => r.result === "down");
  const lines = rows.map((r) => `${r.result === "down" ? "✗" : r.result === "blocked" ? "~" : "✓"} ${r.agent} ${r.what}  ${r.url}  ${r.status ?? r.error}`);
  const end = down.length
    ? `\n${down.length} not answering: ${[...new Set(down.map((r) => r.agent))].join(", ")}.\nIf it stays down, add \`paused: "why"\` to its line in lib/catalog.js so SELLME stops reading it and tells its users.`
    : "\nEvery agent answers. (~ means it's there but turns scripts away.)";
  return `${lines.join("\n")}\n${end}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rows = await checkAll();
  console.log(report(rows));
  process.exit(rows.some((r) => r.result === "down") ? 1 : 0);
}
