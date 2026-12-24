import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ZentaoClient } from "../zentaoClient.js";
import { taskToMarkdown } from "../formatters/taskFormatter.js";
import { bugToMarkdown } from "../formatters/bugFormatter.js";
import { buildMcpResponse } from "../utils/mcpResponse.js";
import { restoreTaskFields, snapshotTask } from "../utils/taskSnapshot.js";

/**
 * Register the task and bug status update MCP tools on the given server.
 *
 * @param server The MCP Server instance.
 * @param client Authenticated ZentaoClient used to update data.
 */
export function registerStatusTools(server: McpServer, client: ZentaoClient): void {
  // ─── Task Status Update Tool ───────────────────────────────────────────────
  server.registerTool(
    "zentao_update_task_status",
    {
      description: "Update the status of a task and optionally add a comment/remark. The task's other fields (assignee, module, estimate, dates, description...) are preserved.",
      inputSchema: {
        taskId: z.union([z.string(), z.number()]).describe("Task ID"),
        action: z.enum(["start", "finish", "close", "pause", "cancel", "restart"]).describe("Status transition action"),
        comment: z.string().optional().describe("Optional comment/remark to attach to this action"),
        consumed: z.number().optional().describe("Optional hours consumed (used for 'start' or 'finish')"),
        finishedDate: z.string().optional().describe("Optional actual finish date YYYY-MM-DD (used for 'finish', defaults to today)"),
        realStarted: z.string().optional().describe("Optional actual start date YYYY-MM-DD (used for 'start' or 'finish')"),
        assignedTo: z.string().optional().describe("Optional user account to assign to next (used for 'start', 'pause', 'finish' or 'restart'; defaults to the current assignee)"),
        left: z.number().optional().describe("Optional left hours (used for 'start' or 'restart'; 'start' defaults to the task's own remaining hours)"),
      },
    },
    async ({ taskId, action, comment, consumed, finishedDate, realStarted, assignedTo, left }) => {
      const payload: any = {};
      if (comment !== undefined) payload.comment = comment;

      // ZenTao blanks fields missing from a status request, so read the current
      // task (bypassing the cache) and carry its values over.
      client.clearCache();
      const task = await client.getTaskDetails(taskId);
      const expected = snapshotTask(task);

      // 'close' and 'cancel' reassign the task by design, and finishing a team
      // task hands it to the next member; leave the assignee to ZenTao there.
      const isTeamTask = Boolean(task.mode) || Object.keys(task.team ?? {}).length > 0;
      const keepsAssignee =
        action !== "close" && action !== "cancel" && !(action === "finish" && isTeamTask);
      if (keepsAssignee) {
        if (assignedTo) expected.assignedTo = assignedTo;
        if (expected.assignedTo) payload.assignedTo = expected.assignedTo;
      } else {
        delete expected.assignedTo;
        if (assignedTo && action === "finish") payload.assignedTo = assignedTo;
      }

      if (action === "finish") {
        // Zentao requires realStarted; fall back to the task's own dates.
        let taskRealStarted = task.realStarted || task.estStarted || "";
        if (taskRealStarted.includes("T")) {
          taskRealStarted = taskRealStarted.split("T")[0];
        }
        payload.realStarted = realStarted || taskRealStarted || new Date().toISOString().split("T")[0];
        payload.finishedDate = finishedDate || new Date().toISOString().split("T")[0];
        payload.currentConsumed = consumed !== undefined ? consumed : (task.consumed || task.estimate || 1);
      } else if (action === "start") {
        payload.realStarted = realStarted || new Date().toISOString().split("T")[0];
        const spent = consumed ?? Number(task.consumed);
        if (consumed !== undefined || spent) payload.consumed = spent;
        // ZenTao treats a missing `left` as 0 and rejects a start where both
        // consumed and left are 0, so send the task's own remaining hours.
        const remaining = left ?? (Number(task.left) || Number(task.estimate));
        if (remaining) payload.left = remaining;
      } else if (action === "restart") {
        if (Number(task.consumed)) payload.consumed = Number(task.consumed);
        const remaining = left ?? Number(task.left);
        if (left !== undefined || remaining) payload.left = remaining;
      }

      const written = await client.updateTaskStatus(taskId, action, payload);
      const { task: updatedTask, note } = await restoreTaskFields(client, taskId, expected, written);

      const downloadedImages: string[] = [];
      const markdown = await taskToMarkdown(updatedTask, client, downloadedImages);
      const output = `### Successfully updated task status to '${updatedTask.status || "updated"}'!\n\n${note ? `${note}\n\n` : ""}${markdown}`;
      
      return await buildMcpResponse(output, downloadedImages);
    }
  );

  // ─── Bug Status Update Tool ────────────────────────────────────────────────
  server.registerTool(
    "zentao_update_bug_status",
    {
      description: "Update the status of a bug and optionally add a comment/remark. 'confirm' acknowledges the bug (it stays active); 'resolve', 'close' and 'activate' change its status.",
      inputSchema: {
        bugId: z.union([z.string(), z.number()]).describe("Bug ID"),
        action: z.enum(["confirm", "resolve", "close", "activate"]).describe("Status transition action"),
        comment: z.string().optional().describe("Optional comment/remark to attach to this action"),
        resolution: z.enum(["fixed", "bydesign", "postponed", "external", "notrepro", "willnotfix"]).optional().describe("Resolution type (required for 'resolve', defaults to 'fixed')"),
        resolvedBuild: z.string().optional().describe("Build ID/name in which the bug was resolved (used for 'resolve', defaults to 'trunk')"),
        resolvedDate: z.string().optional().describe("Optional date of resolution YYYY-MM-DD (used for 'resolve', defaults to today)"),
        assignedTo: z.string().optional().describe("Optional user account to assign to next (used for 'confirm', 'resolve' or 'activate')"),
        openedBuild: z.string().optional().describe("Optional build ID/name where bug was found (used for 'activate')"),
      },
    },
    async ({ bugId, action, comment, resolution, resolvedBuild, resolvedDate, assignedTo, openedBuild }) => {
      const payload: any = {};
      if (comment !== undefined) payload.comment = comment;

      if (action === "resolve") {
        payload.resolution = resolution || "fixed";
        payload.resolvedBuild = resolvedBuild || "trunk";
        payload.resolvedDate = resolvedDate || new Date().toISOString().split("T")[0];
        if (assignedTo) payload.assignedTo = assignedTo;
      } else if (action === "activate") {
        if (assignedTo) payload.assignedTo = assignedTo;
        if (openedBuild) payload.openedBuild = openedBuild;
      } else if (action === "confirm") {
        if (assignedTo) payload.assignedTo = assignedTo;
      }

      const updatedBug = await client.updateBugStatus(bugId, action, payload);

      const downloadedImages: string[] = [];
      const markdown = await bugToMarkdown(updatedBug, client, downloadedImages);
      const headline = action === "confirm"
        ? "### Successfully confirmed the bug!"
        : `### Successfully updated bug status to '${updatedBug.status || "updated"}'!`;
      const output = `${headline}\n\n${markdown}`;
      
      return await buildMcpResponse(output, downloadedImages);
    }
  );
}
