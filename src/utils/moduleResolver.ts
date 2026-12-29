import { ZentaoClient } from "../zentaoClient.js";

/** A task module flattened out of ZenTao's module tree. */
export interface FlatModule {
  id: number;
  /** Full path as shown in the web UI, e.g. `/Team/Member`. */
  path: string;
}

/**
 * Flatten ZenTao's nested module tree into a list of IDs and full paths.
 * Products and branches sit in that tree without an ID: they stay in the path
 * of the modules below them, but are not modules themselves.
 */
export function flattenModules(nodes: any, parentPath = ""): FlatModule[] {
  const list: any[] = Array.isArray(nodes) ? nodes : Object.values(nodes ?? {});
  return list.flatMap((node) => {
    const path = `${parentPath}/${node.name}`;
    const id = Number(node.id);
    return [...(id > 0 ? [{ id, path }] : []), ...flattenModules(node.children, path)];
  });
}

/** Normalize a module path for comparison (case, slashes, spacing). */
function normalize(path: string): string {
  return path
    .split("/")
    .map((part) => part.trim().replace(/\s+/g, " ").toLowerCase())
    .filter(Boolean)
    .join("/");
}

/**
 * Resolve a module given as an ID, a full path or a bare name to its ID.
 * ZenTao silently ignores unknown modules, so names that do not match exactly
 * one module are rejected here instead of being sent.
 *
 * @param client         Authenticated ZentaoClient.
 * @param module         Module ID, full path or name.
 * @param getExecutionId Supplies the execution to look in (only called for names).
 */
export async function resolveTaskModule(
  client: ZentaoClient,
  module: string | number,
  getExecutionId: () => Promise<string | number>
): Promise<number> {
  if (/^\d+$/.test(String(module).trim())) return Number(module);

  const wanted = normalize(String(module));
  const executionId = await getExecutionId();
  const modules = flattenModules(await client.listTaskModules(executionId));

  const exact = modules.filter((m) => normalize(m.path) === wanted);
  const matches = exact.length || !wanted
    ? exact
    : modules.filter((m) => normalize(m.path).endsWith(`/${wanted}`));

  if (matches.length === 1) return matches[0].id;
  if (matches.length > 1) {
    const options = matches.map((m) => `${m.path} (${m.id})`).join(", ");
    throw new Error(`Module "${module}" is ambiguous in execution ${executionId}: ${options}`);
  }
  throw new Error(`Module "${module}" not found in execution ${executionId}. Use zentao_list_modules to see the available modules.`);
}
