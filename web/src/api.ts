import type {
  BootstrapPayload,
  DirsResponse,
  FilePreviewResponse,
  HistoryPage,
  SessionStats,
  TreeResponse,
} from '../../shared/types';

/** REST 请求失败：携带 HTTP 状态码与可读的中文错误信息。 */
export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

const ERROR_TEXT: Record<string, string> = {
  bad_request: '请求参数无效。',
  unknown_session: '会话不存在或尚未加载。',
  not_found: '资源不存在。',
  fs_error: '文件读取失败。',
};

async function requestJson<T>(url: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url);
  } catch {
    throw new ApiError(0, '无法连接本地服务，请确认服务已启动。');
  }

  if (!response.ok) {
    let detail = '';
    try {
      const body = (await response.json()) as { error?: unknown; message?: unknown };
      if (typeof body.error === 'string') {
        detail = ERROR_TEXT[body.error] ?? body.error;
      } else if (typeof body.message === 'string') {
        detail = body.message;
      }
    } catch {
      // 响应体不是 JSON：忽略，使用通用文案。
    }
    const suffix = detail.length > 0 ? `：${detail}` : '';
    throw new ApiError(response.status, `请求失败（${response.status}）${suffix}`);
  }

  return (await response.json()) as T;
}

function flag(value: boolean): string {
  return value ? '1' : '0';
}

export async function fetchBootstrap(
  scope: 'default' | 'all',
  includeArchived: boolean,
): Promise<BootstrapPayload> {
  return requestJson<BootstrapPayload>(
    `/api/bootstrap?scope=${encodeURIComponent(scope)}&includeArchived=${flag(includeArchived)}`,
  );
}

export async function fetchMessages(
  sessionId: string,
  opts?: { limit?: number; offset?: number },
): Promise<HistoryPage> {
  const params = new URLSearchParams();
  if (opts?.limit !== undefined) {
    params.set('limit', String(opts.limit));
  }
  if (opts?.offset !== undefined) {
    params.set('offset', String(opts.offset));
  }
  const query = params.toString();
  return requestJson<HistoryPage>(
    `/api/sessions/${encodeURIComponent(sessionId)}/messages${query.length > 0 ? `?${query}` : ''}`,
  );
}

export async function fetchSessionStats(sessionId: string): Promise<SessionStats> {
  return requestJson<SessionStats>(
    `/api/sessions/${encodeURIComponent(sessionId)}/stats`,
  );
}

export async function fetchTree(root: string, path: string, showHidden: boolean): Promise<TreeResponse> {
  return requestJson<TreeResponse>(
    `/api/fs/tree?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}&showHidden=${flag(showHidden)}`,
  );
}

export async function fetchFile(root: string, path: string): Promise<FilePreviewResponse> {
  return requestJson<FilePreviewResponse>(
    `/api/fs/file?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`,
  );
}

export async function fetchDirs(path?: string): Promise<DirsResponse> {
  const query = path === undefined ? '' : `?path=${encodeURIComponent(path)}`;
  return requestJson<DirsResponse>(`/api/fs/dirs${query}`);
}

/** 文件原始内容（图片等）直连 URL，参数经 URL 编码。 */
export function rawFileUrl(root: string, path: string): string {
  return `/api/fs/file?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}&raw=1`;
}
