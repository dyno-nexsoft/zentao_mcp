import axios, { AxiosInstance } from 'axios';
import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as https from 'https';
import * as path from 'path';
import * as stream from 'stream';
import { formatSize, getMimeType, parseSize } from './utils/fileUtils.js';

dotenv.config();

/**
 * Resolution label map for bug actions.
 * Defined at module level to avoid re-allocating the object on every call to
 * `generateActionDesc`.
 */
const RESOLUTION_LABEL_MAP: Record<string, string> = {
  fixed:       '已解决',
  design:      '设计如此',
  duplicate:   '重复Bug',
  external:    '外部原因',
  notrepro:    '无法重现',
  postponed:   '延期处理',
  willnotfix:  '不予解决',
  tostory:     '转为需求',
};

/**
 * User fields that may be stored as a plain account string in the classic API
 * and need to be normalised to `{ account, realname }` objects.
 */
const USER_FIELDS = [
  'openedBy', 'assignedTo', 'resolvedBy',
  'closedBy', 'finishedBy', 'canceledBy', 'lastEditedBy',
] as const;

/**
 * Records requested per page when the caller gives no limit. ZenTao's own
 * default is lower: 5 on its `/user` "assigned to me" entry, 20 on most lists.
 */
export const DEFAULT_LIST_LIMIT = 100;

/**
 * Extensions ZenTao treats as dangerous. One such file makes it discard every
 * file of the request without an error.
 */
const BLOCKED_EXTENSIONS = new Set([
  'php', 'php3', 'php4', 'php5', 'phtml', 'jsp', 'py', 'rb', 'asp', 'aspx', 'ashx',
  'asa', 'cer', 'cdx', 'aspl', 'shtm', 'shtml', 'html', 'htm',
]);

/** Records requested at a time when a list is read to its end. */
const LIST_PAGE_SIZE = 500;

/** Paging options for the list requests. */
export interface Paging {
  /** Records per page (per field for `getMyWork`). */
  limit?: number;
  /** 1-based page number. */
  page?: number;
}

/**
 * Client for communicating with the Zentao API.
 * Handles authentication, automatic token injection, session expiration retries,
 * and standard API requests for projects, executions, tasks, bugs, and attachments.
 */
export class ZentaoClient {
  private client: AxiosInstance;
  private token: string | null = null;
  private account = process.env.ZENTAO_ACCOUNT || '';
  private password = process.env.ZENTAO_PASSWORD || '';
  private baseUrl = process.env.ZENTAO_BASE_URL || '';
  private getCache = new Map<string, { data: any; timestamp: number }>();
  private cacheTtlMs = 2 * 60 * 1000; // 2 minutes TTL
  /** In-flight request map prevents cache stampede under concurrent calls. */
  private inFlightRequests = new Map<string, Promise<any>>();

  // ─── Computed properties ─────────────────────────────────────────────────────

  /**
   * Returns the web base URL (without the API path suffix).
   * Used by both `getFallbackClassicData` and `addComment` to avoid duplicating
   * the same string-split logic in two places.
   */
  private get webBaseUrl(): string {
    if (this.baseUrl.includes('/api.php/v1')) {
      return this.baseUrl.split('/api.php/v1')[0];
    }
    return this.baseUrl.split('/api/v1')[0];
  }

  /**
   * Public getter exposing the web base URL.
   */
  public get webUrl(): string {
    return this.webBaseUrl;
  }

  // ─── Cache helpers ────────────────────────────────────────────────────────────

  /**
   * Clears the in-memory cache for GET requests. Helpful for testing.
   */
  public clearCache(): void {
    this.getCache.clear();
  }

  /**
   * Helper method to perform GET requests with caching.
   * 
   * @param url The API endpoint path.
   * @returns The response data.
   */
  private async get<T>(url: string): Promise<T> {
    const cached = this.getCache.get(url);
    const now = Date.now();
    if (cached && now - cached.timestamp < this.cacheTtlMs) {
      return cached.data;
    }

    // If a request for this URL is already in-flight, reuse its promise
    // instead of firing a duplicate HTTP request (prevents cache stampede).
    if (this.inFlightRequests.has(url)) {
      return this.inFlightRequests.get(url) as Promise<T>;
    }

    const requestPromise = this.client
      .get<T>(url)
      .then((res) => {
        this.getCache.set(url, { data: res.data, timestamp: Date.now() });
        return res.data;
      })
      .finally(() => {
        this.inFlightRequests.delete(url);
      });

    this.inFlightRequests.set(url, requestPromise);
    return requestPromise;
  }

  /**
   * Reads one of ZenTao's lists: a single page when `paging` is given, the
   * whole list otherwise.
   *
   * ZenTao returns only the first 20 or 100 records when no `limit` is sent,
   * while `total` still reports the full count, so a limit is always sent. For
   * a page past the end it repeats its last page, which happens here when the
   * list got shorter while being read.
   *
   * @param path   The API path, with its own query if it has one.
   * @param key    The field of the response holding the records.
   * @param paging The page to read; leave out to read every page.
   */
  private async getList(path: string, key: string, paging?: Paging): Promise<any> {
    const limit = paging ? paging.limit ?? DEFAULT_LIST_LIMIT : LIST_PAGE_SIZE;
    const getPage = (page: number) =>
      this.get<any>(`${path}${path.includes('?') ? '&' : '?'}limit=${limit}&page=${page}`);

    const first = await getPage(paging?.page ?? 1);
    if (paging || !Array.isArray(first?.[key])) return first;

    const items = [...first[key]];
    const pageCount = Math.ceil(Number(first.total) / (Number(first.limit) || limit));
    for (let page = 2; page <= pageCount; page++) {
      const next = await getPage(page);
      if (Number(next?.page ?? page) < page) break;
      items.push(...(next?.[key] ?? []));
    }
    return { ...first, [key]: items };
  }

  // ─── Constructor & interceptors ───────────────────────────────────────────────

  /**
   * Initializes the Axios client with base configurations and registers interceptors
   * to automatically inject token headers and handle token expiration (401 errors).
   * 
   * @param customClient Optional custom AxiosInstance for dependency injection/testing.
   */
  constructor(customClient?: AxiosInstance) {
    const allowInsecure = process.env.ZENTAO_ALLOW_INSECURE_SSL === 'true';
    this.client = customClient || axios.create({
      baseURL: this.baseUrl,
      headers: {
        'Content-Type': 'application/json',
      },
      httpsAgent: allowInsecure
        ? new https.Agent({ rejectUnauthorized: false })
        : undefined,
    });

    // Add a request interceptor to automatically add the token and handle retries
    this.client.interceptors.request.use(async (config) => {
      // Don't add token if we are requesting a token
      if (config.url === '/tokens') return config;

      if (!this.token) {
        await this.login();
      }
      
      if (this.token) {
        config.headers['Token'] = this.token;
      }
      return config;
    });

    // Add response interceptor to handle 401 Unauthorized (token expiry)
    this.client.interceptors.response.use(
      (response) => response,
      async (error) => {
        const originalRequest = error.config;
        if (error.response?.status === 401 && !originalRequest._retry && originalRequest.url !== '/tokens') {
          originalRequest._retry = true;
          await this.login();
          if (this.token) {
            originalRequest.headers['Token'] = this.token;
            return this.client(originalRequest);
          }
        }
        return Promise.reject(error);
      }
    );
  }

  // ─── Authentication ───────────────────────────────────────────────────────────

  /**
   * Performs authentication request to Zentao API to obtain a token.
   * Updates the internal token state upon successful login.
   * 
   * @throws {Error} If account/password env vars are missing or if the API request fails.
   */
  public async login(): Promise<void> {
    if (!this.account || !this.password) {
      throw new Error('ZENTAO_ACCOUNT or ZENTAO_PASSWORD is not set in environment variables');
    }
    const response = await this.client.post('/tokens', {
      account: this.account,
      password: this.password,
    });
    if (response.data && response.data.token) {
      this.token = response.data.token;
    } else {
      throw new Error('Login failed: Token not found in response');
    }
  }

  // ─── Private helpers ──────────────────────────────────────────────────────────

  /**
   * Helper to generate standard action descriptions when they are not present in classic API.
   */
  private generateActionDesc(act: any, userMap: Record<string, string>): string {
    const actorName = userMap[act.actor] || act.actor || 'User';
    let extraName = act.extra || '';
    if (userMap[extraName]) {
      extraName = userMap[extraName];
    } else if (RESOLUTION_LABEL_MAP[extraName]) {
      extraName = RESOLUTION_LABEL_MAP[extraName];
    }

    switch (act.action) {
      case 'opened':
        return `由 <strong>${actorName}</strong> 创建。`;
      case 'assigned':
        return `由 <strong>${actorName}</strong> 指派给 <strong>${extraName}</strong>。`;
      case 'started':
        if (act.extra === 'autobychild') {
          return `由 <strong>${actorName}</strong> 启动子任务，该任务自动启动。`;
        }
        return `由 <strong>${actorName}</strong> 启动。`;
      case 'finished':
        return `由 <strong>${actorName}</strong> 完成。`;
      case 'resolved':
        return `由 <strong>${actorName}</strong> 解决，方案为 <strong>${extraName}</strong>。`;
      case 'closed':
        return `由 <strong>${actorName}</strong> 关闭。`;
      case 'edited':
        return `由 <strong>${actorName}</strong> 编辑。`;
      case 'bugconfirmed':
      case 'confirmed':
        return `由 <strong>${actorName}</strong> 确认Bug。`;
      case 'activated':
        return `由 <strong>${actorName}</strong> 激活。`;
      case 'commented':
        return `由 <strong>${actorName}</strong> 备注。`;
      case 'createchildren':
        return `由 <strong>${actorName}</strong> 创建子任务 ${act.extra || ''}。`;
      default:
        if (act.action && act.action.startsWith('subtask')) {
          return `由 <strong>${actorName}</strong> ${act.action}。`;
        }
        return `由 <strong>${actorName}</strong> 执行了 <strong>${act.action || '未知'}</strong> 操作。`;
    }
  }

  /**
   * Fetches classic JSON API fallback data when REST API returns empty/errors.
   */
  private async getFallbackClassicData(type: 'bug' | 'task', id: string | number): Promise<any> {
    const url = `${this.webBaseUrl}/${type}-view-${id}.json`;
    
    const res = await this.client.get(url, {
      baseURL: '', // override baseURL
    });

    const responseData = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    if (responseData && responseData.status === 'success') {
      const detailData = typeof responseData.data === 'string' ? JSON.parse(responseData.data) : responseData.data;
      if (detailData) {
        const entity = detailData[type];
        if (entity) {
          const userMap = detailData.users || {};
          
          // Normalize user fields
          for (const field of USER_FIELDS) {
            const val = entity[field];
            if (val && typeof val === 'string') {
              entity[field] = {
                account: val,
                realname: userMap[val] || val
              };
            }
          }

          if (entity.assignedTo?.account === 'closed') {
            entity.assignedTo = null;
          }

          // Normalize actions list to sorted array
          let actionsArray: any[] = [];
          if (detailData.actions) {
            if (Array.isArray(detailData.actions)) {
              actionsArray = detailData.actions;
            } else if (typeof detailData.actions === 'object') {
              actionsArray = Object.values(detailData.actions);
              actionsArray.sort((a, b) => (Number(a.id) || 0) - (Number(b.id) || 0));
            }
          }

          // Generate descriptions if missing
          for (const act of actionsArray) {
            if (!act.desc) {
              act.desc = `${act.date || ''}, ` + this.generateActionDesc(act, userMap);
            }
          }
          
          entity.actions = actionsArray;
          return entity;
        }
      }
    }
    throw new Error(`Failed to fetch ${type} details from classic fallback API for ID ${id}`);
  }

  /**
   * Generic helper that fetches entity details from the REST API and falls back
   * to the classic JSON API when the REST response is empty or throws an error.
   * Caches the fallback result under the REST API key so subsequent calls are fast.
   *
   * @param restUrl   The REST API path (e.g. `/tasks/1`).
   * @param type      Entity type passed to `getFallbackClassicData`.
   * @param id        Entity ID passed to `getFallbackClassicData`.
   */
  private async getWithFallback(restUrl: string, type: 'bug' | 'task', id: string | number): Promise<any> {
    const runFallback = async () => {
      const data = await this.getFallbackClassicData(type, id);
      // Cache the fallback result under the REST key so repeated calls are fast.
      this.getCache.set(restUrl, { data, timestamp: Date.now() });
      return data;
    };

    try {
      const data = await this.get<any>(restUrl);
      if (!data || data === '') {
        return runFallback();
      }
      return data;
    } catch {
      return runFallback();
    }
  }

  /**
   * Shared stream-to-file helper used by `downloadFile` and `downloadImageToLocal`.
   * Pipes a readable stream to a local file path, removing the partial file on error.
   *
   * @param readable    A Node.js Readable stream (axios response body).
   * @param targetPath  The local file path to write to.
   * @returns Resolves with `targetPath` on success.
   */
  private pipeStreamToFile(readable: stream.Readable, targetPath: string): Promise<string> {
    const writer = fs.createWriteStream(targetPath);
    return new Promise((resolve, reject) => {
      readable.pipe(writer);
      let writeError: Error | null = null;
      writer.on('error', (err) => {
        writeError = err;
        writer.close();
        // Remove the partial/corrupt file so future calls don't mistake it for a valid download.
        fs.unlink(targetPath, () => { /* best-effort cleanup */ });
        reject(err);
      });
      writer.on('close', () => {
        if (!writeError) resolve(targetPath);
      });
    });
  }

  // ─── Public API ───────────────────────────────────────────────────────────────

  /**
   * Builds the `/user` "assigned to me" URL.
   *
   * ZenTao's `/user` entry pages each requested field and returns only 5 records
   * when no `limit` is sent, while `total` still reports the full count. Always
   * send an explicit `limit` and `page` so callers get the whole list.
   */
  private myWorkUrl(fields: string, opts: Paging = {}): string {
    const limit = opts.limit ?? DEFAULT_LIST_LIMIT;
    const page = opts.page ?? 1;
    return `/user?fields=${fields}&type=assignedTo&limit=${limit}&page=${page}`;
  }

  /**
   * Retrieves tasks and bugs assigned to the current user (my work).
   *
   * @param opts Optional `limit` (records per field) and `page` (1-based).
   * @returns Resolves with the user's work items (tasks and bugs).
   */
  public async getMyWork(opts: Paging = {}): Promise<any> {
    return this.get<any>(this.myWorkUrl('task,bug', opts));
  }

  /**
   * Retrieves only the tasks assigned to the current user.
   *
   * @param opts Optional `limit` (records per page) and `page` (1-based).
   * @returns Resolves with the user's assigned tasks.
   */
  public async getMyTasks(opts: Paging = {}): Promise<any> {
    return this.get<any>(this.myWorkUrl('task', opts));
  }

  /**
   * Retrieves only the bugs assigned to the current user.
   *
   * @param opts Optional `limit` (records per page) and `page` (1-based).
   * @returns Resolves with the user's assigned bugs.
   */
  public async getMyBugs(opts: Paging = {}): Promise<any> {
    return this.get<any>(this.myWorkUrl('bug', opts));
  }

  /**
   * Retrieves details of a specific task.
   * Checks the cache first, otherwise fetches from API.
   * Falls back to classic JSON API if REST API returns empty/invalid response.
   * 
   * @param taskId The ID of the task.
   * @returns Resolves with the task details.
   */
  public async getTaskDetails(taskId: string | number) {
    return this.getWithFallback(`/tasks/${taskId}`, 'task', taskId);
  }

  /**
   * Retrieves details of a specific bug.
   * Checks the cache first, otherwise fetches from API.
   * Falls back to classic JSON API if REST API returns empty/invalid response.
   * 
   * @param bugId The ID of the bug.
   * @returns Resolves with the bug details.
   */
  public async getBugDetails(bugId: string | number) {
    return this.getWithFallback(`/bugs/${bugId}`, 'bug', bugId);
  }

  /**
   * Downloads a file from Zentao API and pipes it to a local file path.
   * 
   * @param fileId The ID of the file to download.
   * @param targetPath The local file path where the file should be saved.
   * @returns A promise that resolves to the targetPath upon success, or rejects with an error.
   */
  public async downloadFile(fileId: string | number, targetPath: string): Promise<string> {
    const res = await this.client.get(`/files/${fileId}`, {
      responseType: 'stream',
    });
    return this.pipeStreamToFile(res.data, targetPath);
  }

  /**
   * Downloads an image from a full authenticated URL and saves it to a local path.
   * Uses the same authenticated Axios client so ZenTao session token is injected automatically.
   *
   * @param imageUrl The full image URL to download (e.g. https://zentao.../file-read-xxx.png).
   * @param targetPath The local file path where the image should be saved.
   * @returns A promise that resolves to the targetPath upon success, or rejects with an error.
   */
  public async downloadImageToLocal(imageUrl: string, targetPath: string): Promise<string> {
    const res = await this.client.get(imageUrl, {
      baseURL: '',        // override baseURL so the full URL is used as-is
      responseType: 'stream',
    });
    return this.pipeStreamToFile(res.data, targetPath);
  }

  /**
   * Helper method to perform POST requests.
   * Clears the cache to ensure subsequent GET requests fetch the updated state.
   * 
   * @param url The API endpoint path.
   * @param data The payload data.
   * @returns The response data.
   */
  public async post<T>(url: string, data?: any): Promise<T> {
    this.clearCache();
    const res = await this.client.post<T>(url, data);
    return res.data;
  }

  /**
   * Helper method to perform PUT requests.
   * Clears the cache to ensure subsequent GET requests fetch the updated state.
   *
   * @param url The API endpoint path.
   * @param data The payload data.
   * @returns The response data.
   */
  public async put<T>(url: string, data?: any): Promise<T> {
    this.clearCache();
    const res = await this.client.put<T>(url, data);
    return res.data;
  }

  /**
   * Creates a new task under the given execution.
   *
   * @param executionId The ID of the execution the task belongs to.
   * @param payload The task fields (e.g. name, type, assignedTo, estimate, pri, desc).
   * @returns The created task object returned by the API.
   */
  public async createTask(executionId: string | number, payload: any) {
    return this.post<any>(`/executions/${executionId}/tasks`, payload);
  }

  /**
   * Updates (edits) an existing task's fields.
   *
   * @param taskId The ID of the task to edit.
   * @param payload The task fields to change (only provided fields are sent).
   * @returns The updated task object returned by the API.
   */
  public async updateTask(taskId: string | number, payload: any) {
    return this.put<any>(`/tasks/${taskId}`, payload);
  }

  /**
   * Creates a new bug under the given product.
   *
   * @param productId The ID of the product the bug belongs to.
   * @param payload The bug fields (e.g. title, type, severity, pri, steps, assignedTo).
   * @returns The created bug object returned by the API.
   */
  public async createBug(productId: string | number, payload: any) {
    return this.post<any>(`/products/${productId}/bugs`, payload);
  }

  /**
   * Lists tasks under the given execution.
   *
   * @param executionId The ID of the execution the tasks belong to.
   * @param paging      The page to read; leave out to read every task.
   * @returns Resolves with `{ total, tasks }` (or a raw list, normalised by caller).
   */
  public async listExecutionTasks(executionId: string | number, paging?: Paging): Promise<any> {
    return this.getList(`/executions/${executionId}/tasks`, 'tasks', paging);
  }

  /**
   * Lists the task modules (nested tree) available in the given execution.
   *
   * @param executionId The ID of the execution.
   * @returns Resolves with the module tree; each node may carry `children`.
   */
  public async listTaskModules(executionId: string | number): Promise<any> {
    const data = await this.get<any>(`/modules?type=task&id=${executionId}`);
    return data?.modules ?? [];
  }

  /**
   * Lists bugs under the given product.
   *
   * @param productId The ID of the product the bugs belong to.
   * @param opts      The page to read (leave out to read every bug), and
   *                  `includeClosed` for the closed bugs ZenTao leaves out by default.
   * @returns Resolves with `{ total, bugs }` (or a raw list, normalised by caller).
   */
  public async listProductBugs(
    productId: string | number,
    { paging, includeClosed = false }: { paging?: Paging; includeClosed?: boolean } = {}
  ): Promise<any> {
    return this.getList(`/products/${productId}/bugs${includeClosed ? '?status=all' : ''}`, 'bugs', paging);
  }

  /**
   * Updates (edits) an existing bug's fields.
   *
   * @param bugId The ID of the bug to edit.
   * @param payload The bug fields to change (only provided fields are sent).
   * @returns The updated bug object returned by the API.
   */
  public async updateBug(bugId: string | number, payload: any) {
    return this.put<any>(`/bugs/${bugId}`, payload);
  }

  /**
   * Updates task status by calling the action endpoint.
   * 
   * @param taskId The ID of the task.
   * @param action The status transition action (e.g. 'start', 'finish', 'close', 'pause', 'cancel').
   * @param payload The request body payload.
   */
  public async updateTaskStatus(taskId: string | number, action: string, payload: any) {
    return this.post<any>(`/tasks/${taskId}/${action}`, payload);
  }

  /**
   * Updates bug status by calling the action endpoint.
   * 
   * @param bugId The ID of the bug.
   * @param action The status transition action (e.g. 'confirm', 'resolve', 'close', 'activate').
   * @param payload The request body payload.
   */
  public async updateBugStatus(bugId: string | number, action: string, payload: any) {
    return this.post<any>(`/bugs/${bugId}/${action}`, payload);
  }

  /**
   * Helper method to perform DELETE requests.
   * Clears the cache to ensure subsequent GET requests fetch the updated state.
   *
   * @param url The API endpoint path.
   * @returns The response data.
   */
  public async delete<T>(url: string): Promise<T> {
    this.clearCache();
    const res = await this.client.delete<T>(url);
    return res.data;
  }

  /** Permanently deletes a task. */
  public async deleteTask(taskId: string | number) {
    return this.delete<any>(`/tasks/${taskId}`);
  }

  /** Permanently deletes a bug. */
  public async deleteBug(bugId: string | number) {
    return this.delete<any>(`/bugs/${bugId}`);
  }

  /**
   * Logs effort against a task (hours spent and hours left).
   *
   * @param taskId The ID of the task.
   * @param payload `{ consumed, left, date?, work? }`.
   */
  public async recordTaskEffort(taskId: string | number, payload: any) {
    return this.post<any>(`/tasks/${taskId}/estimate`, payload);
  }

  /** Lists the products the account can see. */
  public async listProducts(): Promise<any> {
    return this.getList('/products', 'products');
  }

  /** Lists the projects the account can see. */
  public async listProjects(): Promise<any> {
    return this.getList('/projects', 'projects');
  }

  /**
   * Lists executions, optionally only those of one project (for which ZenTao
   * leaves out the finished ones unless asked for all).
   *
   * @param projectId Optional project ID to narrow the list.
   */
  public async listExecutions(projectId?: string | number): Promise<any> {
    const path = projectId === undefined ? '/executions' : `/projects/${projectId}/executions?status=all`;
    return this.getList(path, 'executions');
  }

  /** Lists the users, so an account name can be found for assignment. */
  public async listUsers(): Promise<any> {
    return this.getList('/users', 'users');
  }

  /** Retrieves a document from the doc library, with its content and attachments. */
  public async getDocDetails(docId: string | number): Promise<any> {
    return this.get<any>(`/docs/${docId}`);
  }

  /**
   * Posts to a classic (non-REST) ZenTao action endpoint and normalizes the
   * result. Shared by `addComment`, `editComment`, and `deleteComment`, which
   * all rely on the legacy web action module rather than the REST API.
   *
   * @param actionPath     The action path without extension (e.g. `action-comment-task-123`).
   * @param params         The form body to send; `FormData` when it carries files.
   * @param successMessage Message returned on success.
   * @throws {Error} If the response does not indicate success.
   */
  private async postClassicAction(
    actionPath: string,
    params: URLSearchParams | FormData,
    successMessage: string
  ): Promise<{ result: 'success'; message: string }> {
    if (!this.token) {
      await this.login();
    }

    const url = `${this.webBaseUrl}/${actionPath}.json?zentaosid=${this.token}`;

    // Clear the cache so subsequent fetches reflect the mutation.
    this.clearCache();

    const res = await this.client.post(url, params, {
      baseURL: '', // override baseURL
      headers: {
        'Content-Type': params instanceof FormData ? 'multipart/form-data' : 'application/x-www-form-urlencoded'
      }
    });

    if (res.status === 200 && typeof res.data === 'string' && res.data.includes('reload')) {
      return { result: 'success', message: successMessage };
    }

    const responseData = typeof res.data === 'string' && res.data.startsWith('{') ? JSON.parse(res.data) : res.data;
    // A `data` + `md5` pair is ZenTao rendering the form page: PHP emptied a body over its post_max_size.
    if (responseData?.md5 !== undefined && responseData?.data !== undefined) {
      throw new Error(`ZenTao received an empty form for '${actionPath}', so nothing was saved. The attachments are probably too large together; send fewer or smaller files.`);
    }
    if (responseData && (responseData.status === 'success' || responseData.result === 'success')) {
      return { result: 'success', message: successMessage };
    }

    throw new Error(`Classic action '${actionPath}' failed. Response: ${typeof res.data === 'string' ? res.data.substring(0, 200) : JSON.stringify(res.data)}`);
  }

  /** The largest file ZenTao accepts, in bytes, or `null` when it does not say. */
  private async maxUploadSize(): Promise<number | null> {
    try {
      const res = await this.client.get(`${this.webBaseUrl}/index.php?mode=getconfig`, { baseURL: '' });
      const config = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
      return parseSize(config?.maxUploadSize);
    } catch {
      return null;
    }
  }

  /**
   * Builds the body of a comment request. ZenTao reads attachments from the
   * multipart field `files[]`, and drops the ones it does not take without
   * saying so, so every file is checked here before anything is sent.
   *
   * @param field   The field ZenTao reads the text from.
   * @param comment The comment text.
   * @param files   Absolute paths of local files to attach.
   * @throws {Error} If a path is relative, or its file is missing, empty, too large, or of a blocked type.
   */
  private async commentBody(
    field: string,
    comment: string,
    files: string[]
  ): Promise<URLSearchParams | FormData> {
    if (files.length === 0) {
      return new URLSearchParams([[field, comment]]);
    }

    const maxSize = await this.maxUploadSize();
    const form = new FormData();
    form.append(field, comment);
    for (const file of files) {
      if (!path.isAbsolute(file)) {
        throw new Error(`Attachment path must be absolute: ${file}`);
      }
      const stats = await fs.promises.stat(file).catch(() => null);
      if (!stats?.isFile()) {
        throw new Error(`Attachment not found: ${file}`);
      }
      if (stats.size === 0) {
        throw new Error(`Attachment is empty: ${file}`);
      }
      if (maxSize !== null && stats.size > maxSize) {
        throw new Error(`Attachment is ${formatSize(stats.size)}, over ZenTao's limit of ${formatSize(maxSize)}: ${file}`);
      }
      if (BLOCKED_EXTENSIONS.has(path.extname(file).slice(1).toLowerCase())) {
        throw new Error(`ZenTao does not accept this file type, zip it first: ${file}`);
      }
      const type = getMimeType(file) ?? 'application/octet-stream';
      form.append('files[]', new Blob([await fs.promises.readFile(file)], { type }), path.basename(file));
    }
    return form;
  }

  /**
   * Adds a comment to a task or a bug using the classic action comment endpoint.
   *
   * @param type The object type ('task' or 'bug').
   * @param id The ID of the object.
   * @param comment The text of the comment to add.
   * @param files Absolute paths of local files to attach to the comment.
   */
  public async addComment(
    type: 'task' | 'bug',
    id: string | number,
    comment: string,
    files: string[] = []
  ): Promise<any> {
    const params = await this.commentBody('comment', comment, files);
    return this.postClassicAction(`action-comment-${type}-${id}`, params, 'Comment added successfully');
  }

  /**
   * Edits an existing comment (action record) by its action ID.
   * ZenTao's classic `editComment` endpoint expects the new text under the
   * `lastComment` field.
   *
   * @param actionId The action ID of the comment to edit (see `zentao_get_comments`).
   * @param comment  The new comment text.
   * @param files    Absolute paths of local files to add; files already attached stay.
   */
  public async editComment(actionId: string | number, comment: string, files: string[] = []): Promise<any> {
    const params = await this.commentBody('lastComment', comment, files);
    return this.postClassicAction(`action-editComment-${actionId}`, params, 'Comment updated successfully');
  }

  /**
   * Deletes a comment (action record) by hiding it from the timeline.
   * ZenTao has no hard-delete for comments; `hideOne` performs a soft delete
   * that can be restored from the trash by an admin.
   *
   * @param actionId The action ID of the comment to delete (see `zentao_get_comments`).
   */
  public async deleteComment(actionId: string | number): Promise<any> {
    return this.postClassicAction(`action-hideOne-${actionId}`, new URLSearchParams(), 'Comment deleted (hidden) successfully');
  }
}
