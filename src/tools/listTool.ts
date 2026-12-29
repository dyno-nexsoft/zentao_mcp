import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ZentaoClient } from "../zentaoClient.js";
import { tasksToMarkdown, bugsToMarkdown, pageOfMatches } from "../formatters/listFormatter.js";
import { mcpText } from "../utils/mcpResponse.js";
import { flattenModules } from "../utils/moduleResolver.js";
import { pagingSchema } from "../utils/paging.js";

/**
 * Register the list MCP tools on the given server.
 *
 * @param server The MCP Server instance.
 * @param client Authenticated ZentaoClient used to fetch data.
 */
export function registerListTools(server: McpServer, client: ZentaoClient): void {
  // ─── List Tasks Tool ───────────────────────────────────────────────────────
  server.registerTool(
    "zentao_list_tasks",
    {
      description: "List tasks in an execution (optionally filtered by keyword)",
      inputSchema: {
        executionId: z.union([z.string(), z.number()]).describe("Execution ID to list tasks from"),
        keyword: z.string().optional().describe("Optional keyword to filter tasks by name"),
        ...pagingSchema,
      },
    },
    async ({ executionId, keyword, limit, page }) => {
      const paging = { limit, page };
      const data = keyword
        ? pageOfMatches(await client.listExecutionTasks(executionId), "tasks", { keyword }, paging)
        : await client.listExecutionTasks(executionId, paging);
      const markdown = tasksToMarkdown(data, client);
      return mcpText(keyword ? `Filtered by keyword: "${keyword}"\n\n${markdown}` : markdown);
    }
  );

  // ─── List Modules Tool ─────────────────────────────────────────────────────
  server.registerTool(
    "zentao_list_modules",
    {
      description: "List the task modules (ID and full path) of an execution (optionally filtered by keyword)",
      inputSchema: {
        executionId: z.union([z.string(), z.number()]).describe("Execution ID to list task modules from"),
        keyword: z.string().optional().describe("Optional keyword to filter modules by path"),
      },
    },
    async ({ executionId, keyword }) => {
      const needle = keyword?.toLowerCase() ?? "";
      const modules = flattenModules(await client.listTaskModules(executionId))
        .filter((m) => m.path.toLowerCase().includes(needle));
      if (modules.length === 0) return mcpText("*No modules found.*");
      return mcpText(modules.map((m) => `- ${m.id}: ${m.path}`).join("\n"));
    }
  );

  // ── List Bugs Tool ─────────────────────────────────────────────────────────
  server.registerTool(
    "zentao_list_bugs",
    {
      description:
        "List the bugs of a product that are not closed (optionally filtered by keyword). For closed bugs use zentao_search with status 'closed'.",
      inputSchema: {
        productId: z.union([z.string(), z.number()]).describe("Product ID to list bugs from"),
        keyword: z.string().optional().describe("Optional keyword to filter bugs by title"),
        ...pagingSchema,
      },
    },
    async ({ productId, keyword, limit, page }) => {
      const paging = { limit, page };
      const data = keyword
        ? pageOfMatches(await client.listProductBugs(productId), "bugs", { keyword }, paging)
        : await client.listProductBugs(productId, { paging });
      const markdown = bugsToMarkdown(data, client);
      return mcpText(keyword ? `Filtered by keyword "${keyword}"\n\n${markdown}` : markdown);
    }
  );
}