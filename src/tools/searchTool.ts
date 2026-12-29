import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ZentaoClient } from "../zentaoClient.js";
import { tasksToMarkdown, bugsToMarkdown, pageOfMatches, SearchFilters } from "../formatters/listFormatter.js";
import { mcpText } from "../utils/mcpResponse.js";
import { pagingSchema } from "../utils/paging.js";

/**
 * Register the search MCP tool on the given server.
 *
 * ZenTao has no dedicated full-text search REST endpoint, so this tool
 * fetches a scoped list (execution tasks or product bugs) and filters it
 * client-side — by keyword, and by any of the other [SearchFilters].
 *
 * @param server The MCP Server instance.
 * @param client Authenticated ZentaoClient used to fetch data.
 */
export function registerSearchTool(server: McpServer, client: ZentaoClient): void {
  server.registerTool(
    "zentao_search",
    {
      description:
        "Search tasks or bugs within a scope (execution or product), filtering by any " +
        "combination of keyword, status, priority, severity, assignee, and opened-date range. " +
        "Closed bugs are only searched with status 'closed'",
      inputSchema: {
        type: z.enum(["task", "bug"]).describe("Entity type to search"),
        keyword: z.string().optional().describe("Keyword to match against task name / bug title"),
        executionId: z.union([z.string(), z.number()]).optional().describe("Scope to search tasks in (execution ID); required when type=task"),
        productId: z.union([z.string(), z.number()]).optional().describe("Scope to search bugs in (product ID); required when type=bug"),
        status: z.string().optional().describe("Filter by exact status (e.g. 'active'/'resolved'/'closed' for bugs, 'wait'/'doing'/'done' for tasks)"),
        pri: z.number().optional().describe("Filter by priority (1=highest .. 4=lowest)"),
        severity: z.number().optional().describe("Filter by severity (bugs only, 1=highest .. 4=lowest)"),
        assignedTo: z.string().optional().describe("Filter by assignee's account"),
        openedAfter: z.string().optional().describe("Only bugs opened on/after this date (bugs only, YYYY-MM-DD)"),
        openedBefore: z.string().optional().describe("Only bugs opened on/before this date (bugs only, YYYY-MM-DD)"),
        ...pagingSchema,
      },
    },
    async ({ type, keyword, executionId, productId, status, pri, severity, assignedTo, openedAfter, openedBefore, limit, page }) => {
      const filters: SearchFilters = { keyword, status, pri, severity, assignedTo, openedAfter, openedBefore };
      const paging = { limit, page };

      if (type === "task") {
        if (!executionId) {
          throw new Error("executionId is required when type='task'");
        }
        const data = await client.listExecutionTasks(executionId);
        return mcpText(tasksToMarkdown(pageOfMatches(data, "tasks", filters, paging), client));
      }

      if (!productId) {
        throw new Error("productId is required when type='bug'");
      }
      const includeClosed = status?.trim().toLowerCase() === "closed";
      const data = await client.listProductBugs(productId, { includeClosed });
      const markdown = bugsToMarkdown(pageOfMatches(data, "bugs", filters, paging), client);
      return mcpText(status ? markdown : `${markdown}\n\n*Closed bugs are not included. Pass status 'closed' to search them.*`);
    }
  );
}