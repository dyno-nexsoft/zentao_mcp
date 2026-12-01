import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ZentaoClient, DEFAULT_MY_WORK_LIMIT } from "../zentaoClient.js";
import {
  myWorkToMarkdown,
  myTasksToMarkdown,
  myBugsToMarkdown,
} from "../formatters/myWorkFormatter.js";
import { mcpText } from "../utils/mcpResponse.js";

/** Shared paging input for the "assigned to me" tools. */
const pagingSchema = {
  limit: z
    .number()
    .int()
    .min(1)
    .max(500)
    .optional()
    .describe(`Max records to return (default ${DEFAULT_MY_WORK_LIMIT})`),
  page: z.number().int().min(1).optional().describe("Page number, starting at 1 (default 1)"),
};

/**
 * Register the "assigned to me" MCP tools on the given server.
 *
 * @param server The MCP Server instance.
 * @param client Authenticated ZentaoClient used to fetch and process data.
 */
export function registerMyWorkTool(server: McpServer, client: ZentaoClient): void {
  server.registerTool(
    "zentao_get_assigned_to_me",
    {
      description:
        "Get tasks and bugs assigned to the current user (configured in environment variables). `limit` applies to tasks and bugs separately.",
      inputSchema: pagingSchema,
    },
    async ({ limit, page }) => {
      const data = await client.getMyWork({ limit, page });
      const markdown = myWorkToMarkdown(data, client);
      return mcpText(markdown);
    }
  );

  server.registerTool(
    "zentao_get_my_tasks",
    {
      description: "Get only the tasks assigned to the current user (configured in environment variables)",
      inputSchema: pagingSchema,
    },
    async ({ limit, page }) => {
      const data = await client.getMyTasks({ limit, page });
      const markdown = myTasksToMarkdown(data, client);
      return mcpText(markdown);
    }
  );

  server.registerTool(
    "zentao_get_my_bugs",
    {
      description: "Get only the bugs assigned to the current user (configured in environment variables)",
      inputSchema: pagingSchema,
    },
    async ({ limit, page }) => {
      const data = await client.getMyBugs({ limit, page });
      const markdown = myBugsToMarkdown(data, client);
      return mcpText(markdown);
    }
  );
}
