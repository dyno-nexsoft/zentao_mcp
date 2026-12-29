import { jest } from '@jest/globals';
import { flattenModules, resolveTaskModule } from '../src/utils/moduleResolver.js';
import { registerTaskTools } from '../src/tools/taskTool.js';

const TREE = [
  { id: 123, name: 'Mobile Team', children: [{ id: 150, name: 'Sam-Mobile' }, { id: 151, name: 'Alex' }] },
  { id: 124, name: 'Backend Team', children: [{ id: 160, name: 'Alex' }] },
];

function fakeClient(): any {
  return {
    listTaskModules: jest.fn(async () => TREE),
    getTaskDetails: jest.fn(async (id: any) => ({ id, name: 'T', execution: 10, module: 150, moduleTitle: '/Mobile Team/Sam-Mobile' })),
    updateTask: jest.fn(async () => ({})),
    createTask: jest.fn(async () => ({ id: 42 })),
  };
}
const exec = async () => 10;

describe('task modules', () => {
  it('flattens the tree into full paths', () => {
    expect(flattenModules(TREE)).toContainEqual({ id: 150, path: '/Mobile Team/Sam-Mobile' });
  });

  it('keeps products and branches in the path without listing them as modules', () => {
    const tree = [
      { name: 'App', root: 1, type: 'product', children: [
        { id: 200, name: 'Wallet' },
        { name: 'Branch', root: 1, type: 'branch', children: [{ id: 201, name: 'Login' }] },
      ] },
      { name: 'Empty product', root: 2, type: 'product', children: [] },
    ];
    expect(flattenModules(tree)).toEqual([
      { id: 200, path: '/App/Wallet' },
      { id: 201, path: '/App/Branch/Login' },
    ]);
  });

  it('never resolves a product name to a module', async () => {
    const client = { listTaskModules: async () => [{ name: 'App', root: 1, type: 'product', children: [] }] } as any;
    await expect(resolveTaskModule(client, 'App', exec)).rejects.toThrow('not found');
  });

  it('passes numeric IDs through without a lookup', async () => {
    const client = fakeClient();
    expect(await resolveTaskModule(client, '150', exec)).toBe(150);
    expect(client.listTaskModules).not.toHaveBeenCalled();
  });

  it.each(['/Mobile Team/Sam-Mobile', 'mobile team/sam-mobile', 'Sam-Mobile'])(
    'resolves %s', async (name) => {
      expect(await resolveTaskModule(fakeClient(), name, exec)).toBe(150);
    });

  it('rejects unknown, partial, empty and ambiguous names', async () => {
    await expect(resolveTaskModule(fakeClient(), 'Nobody', exec)).rejects.toThrow('not found');
    await expect(resolveTaskModule(fakeClient(), 'Sam', exec)).rejects.toThrow('not found');
    await expect(resolveTaskModule(fakeClient(), '', exec)).rejects.toThrow('not found');
    await expect(resolveTaskModule(fakeClient(), 'Alex', exec)).rejects.toThrow('ambiguous');
  });

  it('sends the resolved ID on create and edit, and shows the module', async () => {
    const handlers: Record<string, (args: any) => Promise<any>> = {};
    const client = fakeClient();
    registerTaskTools({ registerTool: (n: string, _c: any, h: any) => { handlers[n] = h; } } as any, client);

    await handlers.zentao_create_task({ executionId: 10, name: 'T', module: 'Sam-Mobile' });
    expect(client.createTask).toHaveBeenCalledWith(10, expect.objectContaining({ module: 150 }));

    const res = await handlers.zentao_edit_task({ taskId: 42, module: 'Sam-Mobile' });
    expect(client.updateTask).toHaveBeenCalledWith(42, { module: 150 });
    expect(res.content[0].text).toContain('**Module:** /Mobile Team/Sam-Mobile (150)');
  });
});
