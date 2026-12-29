import { jest } from '@jest/globals';
import { registerStatusTools } from '../src/tools/statusTool.js';

/** Capture tool handlers registered on a minimal fake McpServer. */
function setup(updatedBug: any) {
  const handlers: Record<string, (args: any) => Promise<any>> = {};
  const server: any = {
    registerTool: (name: string, _config: any, handler: any) => {
      handlers[name] = handler;
    },
  };
  const client: any = {
    updateBugStatus: jest.fn(async () => updatedBug),
  };
  registerStatusTools(server, client);
  return { handlers, client };
}

describe('bug status tool: confirm', () => {
  it('posts the confirm action without resolution fields', async () => {
    const { handlers, client } = setup({ id: 7, title: 'Bug', status: 'active', confirmed: '1' });

    await handlers.zentao_update_bug_status({ bugId: 7, action: 'confirm', comment: 'Fixed in abc123' });

    expect(client.updateBugStatus).toHaveBeenCalledWith(7, 'confirm', { comment: 'Fixed in abc123' });
  });

  it('passes the assignee through when given', async () => {
    const { handlers, client } = setup({ id: 7, title: 'Bug', status: 'active', confirmed: '1' });

    await handlers.zentao_update_bug_status({ bugId: 7, action: 'confirm', assignedTo: 'dyno' });

    expect(client.updateBugStatus).toHaveBeenCalledWith(7, 'confirm', { assignedTo: 'dyno' });
  });

  it('reports a confirmation and shows the confirmed flag', async () => {
    const { handlers } = setup({ id: 7, title: 'Bug', status: 'active', confirmed: '1' });

    const res = await handlers.zentao_update_bug_status({ bugId: 7, action: 'confirm' });
    const text = res.content[0].text;

    expect(text).toContain('Successfully confirmed the bug');
    expect(text).toContain('**Confirmed:** yes');
  });

  it('keeps the status headline for the other actions', async () => {
    const { handlers, client } = setup({ id: 7, title: 'Bug', status: 'resolved' });

    const res = await handlers.zentao_update_bug_status({ bugId: 7, action: 'resolve' });

    expect(client.updateBugStatus).toHaveBeenCalledWith(7, 'resolve', expect.objectContaining({ resolution: 'fixed' }));
    expect(res.content[0].text).toContain("Successfully updated bug status to 'resolved'");
  });
});

/**
 * Fake ZenTao holding one task. `cleared` lists fields every status change
 * wipes, and `updateTask` persists edits unless `editsStick` is false.
 */
function setupTask(task: any, { cleared = [] as string[], editsStick = true } = {}) {
  const handlers: Record<string, (args: any) => Promise<any>> = {};
  let stored = { ...task };
  const client: any = {
    clearCache: jest.fn(),
    getTaskDetails: jest.fn(async () => ({ ...stored })),
    updateTaskStatus: jest.fn(async () => {
      stored = { ...stored, status: 'doing' };
      for (const field of cleared) stored[field] = null;
      return { ...stored };
    }),
    updateTask: jest.fn(async (_id: any, payload: any) => {
      if (editsStick) stored = { ...stored, ...payload };
      return { ...stored };
    }),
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
    const { start, client } = setupTask(task);
    await start({ taskId: 1, action: 'start', ...args });
    expect(client.updateTaskStatus).toHaveBeenCalledWith(1, 'start', expect.objectContaining({ left: expected }));
  });
});

describe('preserving task data on a status change', () => {
  const task = {
    id: 1, name: 'T', type: 'devel', pri: 3, estimate: 8, left: 5, consumed: 3,
    desc: '<p>Notes</p>', story: 0, module: 150, parent: 0,
    estStarted: '2026-12-24', deadline: '2026-12-24',
    assignedTo: { account: 'Tran', realname: 'Victor' },
  };

  it('sends the current assignee and logged hours when starting', async () => {
    const { start, client } = setupTask(task);
    await start({ taskId: 1, action: 'start' });
    expect(client.updateTaskStatus).toHaveBeenCalledWith(
      1, 'start', expect.objectContaining({ assignedTo: 'Tran', consumed: 3, left: 5 })
    );
    expect(client.updateTask).not.toHaveBeenCalled();
  });

  it('writes back every field ZenTao cleared, and only those', async () => {
    const { start, client } = setupTask(task, { cleared: ['assignedTo', 'module', 'desc', 'deadline'] });
    const res = await start({ taskId: 1, action: 'start' });
    expect(client.updateTask).toHaveBeenCalledWith(1, {
      assignedTo: 'Tran', module: 150, desc: '<p>Notes</p>', deadline: '2026-12-24',
    });
    expect(res.content[0].text).toContain('Restored fields cleared by ZenTao');
  });

  it('warns when a field could not be restored', async () => {
    const { start } = setupTask(task, { cleared: ['module'], editsStick: false });
    const res = await start({ taskId: 1, action: 'start' });
    expect(res.content[0].text).toContain('NOT restored: module');
  });

  it('still reports the status change when restoring throws', async () => {
    const { start, client } = setupTask(task, { cleared: ['module'] });
    client.updateTask.mockRejectedValue(new Error('boom'));
    const res = await start({ taskId: 1, action: 'start' });
    expect(res.content[0].text).toContain("updated task status to 'doing'");
    expect(res.content[0].text).toContain('boom');
  });

  it('lets an explicit assignee win', async () => {
    const { start, client } = setupTask(task, { cleared: ['assignedTo'] });
    await start({ taskId: 1, action: 'finish', assignedTo: 'dyno' });
    expect(client.updateTask).toHaveBeenCalledWith(1, { assignedTo: 'dyno' });
  });

  it.each(['close', 'cancel'])('leaves the assignee to ZenTao on %s', async (action) => {
    const { start, client } = setupTask(task, { cleared: ['assignedTo'] });
    await start({ taskId: 1, action });
    expect(client.updateTaskStatus).toHaveBeenCalledWith(1, action, {});
    expect(client.updateTask).not.toHaveBeenCalled();
  });

  it('does not pull a finished team task back from the next member', async () => {
    const { start, client } = setupTask({ ...task, mode: 'linear' }, { cleared: ['assignedTo'] });
    await start({ taskId: 1, action: 'finish' });
    expect(client.updateTask).not.toHaveBeenCalled();
  });
});
