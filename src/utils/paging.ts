import { z } from "zod";
import { DEFAULT_LIST_LIMIT } from "../zentaoClient.js";

/** Paging input shared by the tools that list or search tasks and bugs. */
export const pagingSchema = {
  limit: z
    .number()
    .int()
    .min(1)
    .max(500)
    .optional()
    .describe(`Max records to return (default ${DEFAULT_LIST_LIMIT})`),
  page: z.number().int().min(1).optional().describe("Page number, starting at 1 (default 1)"),
};

/**
 * Note for a list showing fewer rows than its total, so the reader knows to ask
 * for a larger `limit` or another `page`. Empty when nothing is left out.
 *
 * It names the page when the listing does: asked for a page past the end,
 * ZenTao answers with its last one.
 *
 * @param shown Number of rows shown.
 * @param data  The listing response: `{ total, page?, limit? }`.
 * @param noun  What the rows are, in the plural.
 */
export function truncationNote(shown: number, data: any, noun: string): string[] {
  const total = Number(data?.total);
  if (!Number.isFinite(total) || shown >= total) return [];
  const page = Number(data.page);
  const limit = Number(data.limit);
  const where = page > 0 && limit > 0 ? ` (page ${page} of ${Math.ceil(total / limit)})` : "";
  return [`*Showing ${shown} of ${total} ${noun}${where}. Pass a larger \`limit\` or another \`page\` to see the rest.*`, ""];
}
