import * as fs from 'fs';
import * as http from 'http';
import { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import { ZentaoClient } from '../src/zentaoClient.js';
import { registerCommentTool } from '../src/tools/commentTool.js';
import { parseSize } from '../src/utils/fileUtils.js';

/** PNG signature followed by bytes that are not valid UTF-8. */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x80]);

interface Received {
  url: string;
  type: string;
  body: Buffer;
}

describe('comment attachments', () => {
  const env = { ...process.env };
  let server: http.Server;
  let dir: string;
  let received: Received[];
  let answer: object;
  let handlers: Record<string, (args: any) => Promise<any>>;

  beforeEach(async () => {
    received = [];
    answer = { status: 'success' };
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url?.endsWith('/tokens')) {
          res.end(JSON.stringify({ token: 'mock-token' }));
          return;
        }
        if (req.url?.endsWith('?mode=getconfig')) {
          res.end(JSON.stringify({ version: '21.6', maxUploadSize: '1K' }));
          return;
        }
        received.push({
          url: req.url ?? '',
          type: req.headers['content-type'] ?? '',
          body: Buffer.concat(chunks),
        });
        res.end(JSON.stringify(answer));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    process.env.ZENTAO_BASE_URL = `http://127.0.0.1:${port}/zentao/api.php/v1`;
    process.env.ZENTAO_ACCOUNT = 'test_user';
    process.env.ZENTAO_PASSWORD = 'test_password';
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zentao_comment_'));

    handlers = {};
    const mcp: any = {
      registerTool: (name: string, _config: any, handler: any) => {
        handlers[name] = handler;
      },
    };
    registerCommentTool(mcp, new ZentaoClient());
  });

  afterEach(async () => {
    process.env = { ...env };
    fs.rmSync(dir, { recursive: true, force: true });
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  function write(name: string, content: Buffer | string): string {
    const file = path.join(dir, name);
    fs.writeFileSync(file, content);
    return file;
  }

  /** Reads a multipart body back the way a server would. */
  function parse({ type, body }: Received): Promise<FormData> {
    return new Response(new Uint8Array(body), { headers: { 'Content-Type': type } }).formData();
  }

  it('sends the comment and every file, byte for byte', async () => {
    const files = [write('ảnh chụp.png', PNG), write('app.log', 'line 1\n')];

    const result = await handlers.zentao_add_comment({ type: 'bug', id: 123, comment: 'Nội dung', files });

    expect(result.content[0].text).toBe('Comment added successfully');
    expect(received).toHaveLength(1);
    expect(received[0].url).toContain('/zentao/action-comment-bug-123.json');
    const form = await parse(received[0]);
    expect(form.get('comment')).toBe('Nội dung');
    const sent = form.getAll('files[]') as File[];
    expect(sent.map((file) => [file.name, file.type])).toEqual([
      ['ảnh chụp.png', 'image/png'],
      ['app.log', 'application/octet-stream'],
    ]);
    expect(Buffer.from(await sent[0].arrayBuffer()).equals(PNG)).toBe(true);
  });

  it('adds files to an existing comment', async () => {
    const files = [write('shot.png', PNG)];

    await handlers.zentao_edit_comment({ actionId: 999, comment: 'Same text', files });

    expect(received[0].url).toContain('/zentao/action-editComment-999.json');
    const form = await parse(received[0]);
    expect(form.get('lastComment')).toBe('Same text');
    expect(form.getAll('files[]')).toHaveLength(1);
  });

  it('still sends a plain form when there is no file', async () => {
    await handlers.zentao_add_comment({ type: 'task', id: 5, comment: 'Text only' });

    expect(received[0].type).toContain('application/x-www-form-urlencoded');
    expect(received[0].body.toString()).toBe('comment=Text+only');
  });

  it.each([
    ['relative', () => 'shot.png', 'must be absolute'],
    ['missing', () => path.join(dir, 'nope.png'), 'not found'],
    ['a folder', () => dir, 'not found'],
    ['empty', () => write('empty.png', ''), 'is empty'],
    ['over the server limit', () => write('big.mp4', Buffer.alloc(1025)), 'over ZenTao\'s limit of 1.00 KB'],
    ['of a blocked type', () => write('report.HTML', '<p>'), 'does not accept this file type'],
  ])('refuses a path that is %s, before posting anything', async (_case, file, message) => {
    const files = [write('good.png', PNG), file()];

    await expect(
      handlers.zentao_add_comment({ type: 'bug', id: 1, comment: 'x', files })
    ).rejects.toThrow(message);

    expect(received).toHaveLength(0);
  });

  it('fails when ZenTao answers with the form page instead of saving', async () => {
    answer = { status: 'success', data: '{"title":"Comment"}', md5: 'abc' };

    await expect(
      handlers.zentao_add_comment({ type: 'bug', id: 1, comment: 'x', files: [write('shot.png', PNG)] })
    ).rejects.toThrow('nothing was saved');
  });

  it.each([
    ['100M', 100 * 1024 * 1024],
    ['2048K', 2 * 1024 * 1024],
    ['1G', 1024 * 1024 * 1024],
    ['512', 512],
    ['0', null],
    ['', null],
    [undefined, null],
  ])('reads the PHP size %s', (value, bytes) => {
    expect(parseSize(value)).toBe(bytes);
  });
});
