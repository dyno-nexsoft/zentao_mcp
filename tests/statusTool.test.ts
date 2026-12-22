import { jest } from '@jest/globals';
import { registerStatusTools } from '../src/tools/statusTool.js';

function setup(task: any) {
  const handlers: Record<string, (args: any) => Promise<any>> = {};
  const client: any = {
    getTaskDetails: jest.fn(async () => task),
    updateTaskStatus: jest.fn(async () => ({ ...task, status: 'doing' })),
  };
  registerStatusTools({ registerTool: (n: string, _c: any, h: any) => { handlers[n] = h; } } as any, client);
  return { start: handlers.zentao_update_task_status, client };
}

describe('starting a task', () => {
  it.each([
    [{ id: 1, name: 'T', left: 7.5, estimate: 8 }, {}, 7.5],
    [{ id: 1, name: 'T', left: 0, estimate: 8 }, {}, 8],
    [{ id: 1, name: 'T', left: 7.5, estimate: 8 }, { left: 3 }, 3],
  ])('sends the remaining hours (%#)', async (task, args, expected) => {
    const { start, client } = setup(task);
    await start({ taskId: 1, action: 'start', ...args });
    expect(client.updateTaskStatus).toHaveBeenCalledWith(1, 'start', expect.objectContaining({ left: expected }));
  });
});
