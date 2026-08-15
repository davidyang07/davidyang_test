#!/usr/bin/env node
/**
 * MCP stdio adapter: transport wiring only. The tool contract lives in
 * `mcp-tool.ts`.
 *
 * The repository root is chosen by the human who starts the server, not by the
 * connected model, so authorisation stays with a person.
 */
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  REVIEW_TOOL_ANNOTATIONS,
  REVIEW_TOOL_DESCRIPTION,
  REVIEW_TOOL_NAME,
  REVIEW_TOOL_TITLE,
  createReviewRepositoryHandler,
  reviewRepositoryInputSchema,
} from "./mcp-tool.js";

function resolveRoot(): string {
  const configured = process.argv[2] ?? process.env.INSPECTOR_REPO_ROOT;
  const root = resolve(configured ?? process.cwd());
  const stats = statSync(root);
  if (!stats.isDirectory()) {
    throw new Error(`Repository root is not a directory: ${root}`);
  }
  return root;
}

let root: string;
try {
  root = resolveRoot();
} catch (error) {
  console.error(
    "Cannot start repository-inspector MCP server.",
    "Pass the repository root as the first argument or set INSPECTOR_REPO_ROOT.",
    `\n${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}

const server = new McpServer({ name: "repository-inspector", version: "2.0.0" });

server.registerTool(
  REVIEW_TOOL_NAME,
  {
    title: REVIEW_TOOL_TITLE,
    description: REVIEW_TOOL_DESCRIPTION,
    inputSchema: reviewRepositoryInputSchema,
    annotations: REVIEW_TOOL_ANNOTATIONS,
  },
  createReviewRepositoryHandler(root),
);

await server.connect(new StdioServerTransport());
console.error(`repository-inspector MCP server ready (validation disabled, root: ${root})`);
