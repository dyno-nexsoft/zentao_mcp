/**
 * tools.ts — Public surface of the Zentao MCP tool layer.
 *
 * This file is intentionally thin. It:
 *   1. Creates the shared ZentaoClient singleton.
 *   2. Re-exports formatter functions (bound to the shared client) so
 *      external callers keep the original 2-argument API without changes.
 *   3. Delegates tool registration to focused per-tool modules.
 *
 * To add a new tool: create `src/tools/<name>Tool.ts` and call its
 * register function here — no existing files need to be modified.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ZentaoClient } from "./zentaoClient.js";
import {
  taskToMarkdown as _taskToMarkdown,
} from "./formatters/taskFormatter.js";
import {
  bugToMarkdown as _bugToMarkdown,
} from "./formatters/bugFormatter.js";
import { registerDetailTool }   from "./tools/detailTool.js";
import { registerCommentTool }  from "./tools/commentTool.js";
import { registerStatusTools }  from "./tools/statusTool.js";
import { registerMyWorkTool }   from "./tools/myWorkTool.js";
import { registerTaskTools }    from "./tools/taskTool.js";
import { registerBugTools }     from "./tools/bugTool.js";
import { registerListTools }    from "./tools/listTool.js";
import { registerSearchTool }   from "./tools/searchTool.js";
import { registerLookupTools }  from "./tools/lookupTool.js";
import { registerManageTools }  from "./tools/manageTool.js";
import { registerDocTool }      from "./tools/docTool.js";

// ─── Shared singleton ────────────────────────────────────────────────────────

const client = new ZentaoClient();

// ─── Backward-compatible re-exports ──────────────────────────────────────────
// The formatter modules now accept `client` as an explicit parameter (DI).
// These wrappers preserve the original 2-arg signature for any existing callers.

/** @see formatters/taskFormatter.ts */
export function taskToMarkdown(
  rawTask: any,
  downloadedImages?: string[]
): Promise<string> {
  return _taskToMarkdown(rawTask, client, downloadedImages);
}

/** @see formatters/bugFormatter.ts */
export function bugToMarkdown(
  rawBug: any,
  downloadedImages?: string[]
): Promise<string> {
  return _bugToMarkdown(rawBug, client, downloadedImages);
}

// ─── Tool registration ────────────────────────────────────────────────────────

/**
 * Registers all Zentao MCP tools on the provided server instance.
 *
 * Available tools:
 * - `zentao_get_details`          — Fetch full details of a task or a bug by ID.
 * - `zentao_get_comments`         — Fetch history and comments timeline for task/bug.
 * - `zentao_add_comment`          — Add a comment/remark to a task or a bug.
 * - `zentao_edit_comment`         — Edit an existing comment by its action ID.
 * - `zentao_delete_comment`       — Delete (soft-hide) a comment by its action ID.
 * - `zentao_update_task_status`   — Update a task's status with comments.
 * - `zentao_update_bug_status`    — Update a bug's status with comments.
 * - `zentao_create_task`          — Create a new task under an execution.
 * - `zentao_edit_task`            — Edit an existing task's fields.
 * - `zentao_get_assigned_to_me`   — Get tasks and bugs assigned to the current user.
 * - `zentao_get_my_tasks`         — Get only the tasks assigned to the current user.
 * - `zentao_get_my_bugs`          — Get only the bugs assigned to the current user.
 * - `zentao_create_bug`           — Create a new bug under a product.
 * - `zentao_edit_bug`             — Edit an existing bug's fields.
 * - `zentao_list_tasks`           — List tasks in an execution (optionally filtered).
 * - `zentao_list_modules`         — List the task modules of an execution (optionally filtered).
 * - `zentao_list_bugs`            — List bugs in a product (optionally filtered).
 * - `zentao_search`               — Search tasks or bugs by keyword/status/priority/severity/assignee/opened-date within a scope.
 * - `zentao_list_products`          — List the products.
 * - `zentao_list_projects`          — List the projects.
 * - `zentao_list_executions`        — List the executions, optionally of one project.
 * - `zentao_list_users`             — List the users (find an account to assign to).
 * - `zentao_delete_task`            — Permanently delete a task.
 * - `zentao_delete_bug`             — Permanently delete a bug.
 * - `zentao_record_effort`          — Log hours spent and hours left on a task.
 * - `zentao_download_attachment`    — Download an attachment by file ID.
 * - `zentao_get_doc`                — Read a doc library document by ID or link.
 *
 * @param server The MCP Server instance where the tools will be registered.
 */
export function registerTools(server: McpServer): void {
  registerDetailTool(server, client);
  registerCommentTool(server, client);
  registerStatusTools(server, client);
  registerMyWorkTool(server, client);
  registerTaskTools(server, client);
  registerBugTools(server, client);
  registerListTools(server, client);
  registerSearchTool(server, client);
  registerLookupTools(server, client);
  registerManageTools(server, client);
  registerDocTool(server, client);
}
