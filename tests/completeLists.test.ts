import { jest } from '@jest/globals';
import { ZentaoClient } from '../src/zentaoClient.js';
import { registerListTools } from '../src/tools/listTool.js';
import { registerLookupTools } from '../src/tools/lookupTool.js';
import { registerSearchTool } from '../src/tools/searchTool.js';

const range = (count: number, make: (id: number) => any) =>
  Array.from({ length: count }, (_, i) => make(count - i));

const DATA: Record<string, { key: string; rows: any[]; defaultLimit: number }> = {
  '/products': { key: 'products', rows: range(130, (id) => ({ id, name: `Product ${id}` })), defaultLimit: 100 },
  '/projects': { key: 'projects', rows: range(45, (id) => ({ id, name: `Project ${id}` })), defaultLimit: 20 },
  '/executions': { key: 'executions', rows: range(1203, (id) => ({ id, name: `Sprint ${id}` })), defaultLimit: 20 },
  '/projects/2/executions': {
    key: 'executions',
    rows: range(30, (id) => ({ id, name: `Sprint ${id}`, status: id > 25 ? 'closed' : 'doing' })),
    defaultLimit: 20,
  },
  '/users': { key: 'users', rows: range(60, (id) => ({ account: `user${id}`, realname: `User ${id}` })), defaultLimit: 20 },
  '/executions/7/tasks': {
    key: 'tasks',
    rows: range(620, (id) => ({ id, name: id % 100 === 0 ? `Release ${id}` : `Task ${id}` })),
    defaultLimit: 100,
  },
  '/products/4/bugs': {
    key: 'bugs',
    rows: range(150, (id) => ({ id, title: `Bug ${id}`, status: id > 140 ? 'closed' : 'active' })),
    defaultLimit: 20,
  },
};

/** Answers like ZenTao: its own small limit when none is sent, the last page when asked for one past the end. */
function answer(url: string): any {
  const { pathname, searchParams } = new URL(url, 'http://zentao.test');
  const { key, rows, defaultLimit } = DATA[pathname];
  const hidesClosed = pathname === '/products/4/bugs' || pathname === '/projects/2/executions';
  const visible = hidesClosed && searchParams.get('status') !== 'all'
    ? rows.filter((row) => row.status !== 'closed')
    : rows;
  const limit = Number(searchParams.get('limit')) || defaultLimit;
  const page = Math.min(Number(searchParams.get('page')) || 1, Math.max(1, Math.ceil(visible.length / limit)));
  return { page, total: visible.length, limit, [key]: visible.slice((page - 1) * limit, page * limit) };
}

function setup() {
  const get = jest.fn(async (url: string) => ({ data: answer(url) }));
  const axios: any = { get, interceptors: { request: { use: jest.fn() }, response: { use: jest.fn() } } };
  const client = new ZentaoClient(axios);
  const handlers: Record<string, (args: any) => Promise<any>> = {};
  const server: any = { registerTool: (name: string, _config: any, handler: any) => { handlers[name] = handler; } };
  registerListTools(server, client);
  registerLookupTools(server, client);
  registerSearchTool(server, client);
  const call = async (name: string, args: any = {}): Promise<string> => (await handlers[name](args)).content[0].text;
  return { call, get };
}

const rowCount = (markdown: string) => markdown.split('\n').filter((line) => /^\| \[?[\w]+/.test(line)).length - 1;

describe('lists are complete', () => {
  it.each([
    ['zentao_list_products', {}, 130],
    ['zentao_list_projects', {}, 45],
    ['zentao_list_executions', {}, 1203],
    ['zentao_list_executions', { projectId: 2 }, 30],
    ['zentao_list_users', {}, 60],
  ])('%s %j shows every record', async (tool, args, expected) => {
    const markdown = await setup().call(tool, args);
    expect(markdown).toContain(`**Total:** ${expected}`);
    expect(rowCount(markdown)).toBe(expected);
  });

  it('finds a user who is past the first page', async () => {
    expect(await setup().call('zentao_list_users', { keyword: 'user3' })).toContain('| user3 |');
  });

  it('requests each page once', async () => {
    const { call, get } = setup();
    await call('zentao_list_executions');
    expect(get.mock.calls.map(([url]) => url)).toEqual([
      '/executions?limit=500&page=1',
      '/executions?limit=500&page=2',
      '/executions?limit=500&page=3',
    ]);
  });
});

describe('a list that gets shorter while being read', () => {
  it('does not repeat rows', async () => {
    const rows = range(501, (id) => ({ id, name: `Task ${id}` }));
    const get = jest.fn(async (url: string) => ({
      data: url.endsWith('page=1')
        ? { page: 1, total: 501, limit: 500, tasks: rows.slice(0, 500) }
        : { page: 1, total: 500, limit: 500, tasks: rows.slice(0, 500) },
    }));
    const client = new ZentaoClient({ get, interceptors: { request: { use: jest.fn() }, response: { use: jest.fn() } } } as any);
    expect((await client.listExecutionTasks(7)).tasks).toHaveLength(500);
  });
});

describe('task and bug lists', () => {
  it('shows one page and says how many there are', async () => {
    const { call, get } = setup();
    const markdown = await call('zentao_list_tasks', { executionId: 7 });
    expect(markdown).toContain('**Total:** 620');
    expect(markdown).toContain('Showing 100 of 620 tasks');
    expect(rowCount(markdown)).toBe(100);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('reads the page it is asked for', async () => {
    const markdown = await setup().call('zentao_list_tasks', { executionId: 7, limit: 10, page: 3 });
    expect(rowCount(markdown)).toBe(10);
    expect(markdown).toContain('Task 599');
    expect(markdown).not.toContain('Task 601');
  });

  it('does not flag a complete list', async () => {
    const markdown = await setup().call('zentao_list_bugs', { productId: 4, limit: 200 });
    expect(markdown).toContain('**Total:** 140');
    expect(markdown).not.toContain('Showing');
  });

  it('filters by keyword over the whole list', async () => {
    const markdown = await setup().call('zentao_list_tasks', { executionId: 7, keyword: 'release' });
    expect(markdown).toContain('**Total:** 6');
    expect(rowCount(markdown)).toBe(6);
    expect(markdown).toContain('Release 100');
  });

  it('pages through the matches of a keyword', async () => {
    const markdown = await setup().call('zentao_list_bugs', { productId: 4, keyword: 'bug 1', limit: 5, page: 2 });
    expect(rowCount(markdown)).toBe(5);
    expect(markdown).toContain('Showing 5 of 52 bugs (page 2 of 11)');
    expect(markdown).toContain('| 135 | Bug 135 |');
    expect(markdown).not.toContain('Bug 136');
  });

  it.each([
    [{ executionId: 7, page: 9 }, 'Showing 20 of 620 tasks (page 7 of 7)'],
    [{ executionId: 7, page: 9, keyword: 'release', limit: 4 }, 'Showing 2 of 6 tasks (page 2 of 2)'],
  ])('says which page it shows when asked for one past the end: %j', async (args, note) => {
    expect(await setup().call('zentao_list_tasks', args)).toContain(note);
  });
});

describe('search', () => {
  it('looks past the first page', async () => {
    expect(await setup().call('zentao_search', { type: 'task', executionId: 7, keyword: 'Release 100' })).toContain('**Total:** 1');
    expect(await setup().call('zentao_search', { type: 'bug', productId: 4, keyword: 'Bug 3' })).toContain('Bug 39');
  });

  it('finds closed bugs when asked for them', async () => {
    const markdown = await setup().call('zentao_search', { type: 'bug', productId: 4, status: 'closed' });
    expect(markdown).toContain('**Total:** 10');
    expect(markdown).not.toContain('Closed bugs are not included');
  });

  it('says that closed bugs are left out otherwise', async () => {
    const markdown = await setup().call('zentao_search', { type: 'bug', productId: 4, keyword: 'Bug 145' });
    expect(markdown).toContain('No bugs found');
    expect(markdown).toContain('Closed bugs are not included');
  });

  it('shows one page of the matches', async () => {
    const markdown = await setup().call('zentao_search', { type: 'task', executionId: 7 });
    expect(rowCount(markdown)).toBe(100);
    expect(markdown).toContain('Showing 100 of 620 tasks (page 1 of 7)');
  });
});
