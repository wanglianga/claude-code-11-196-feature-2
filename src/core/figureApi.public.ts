/**
 * 公开 API 客户端（访客窗口与发布台公开预览共用）。
 * 本模块不含任何馆员令牌、馆员接口或馆内原图路径，
 * 访客窗口的依赖闭包里只包含本模块，可安全整体下发。
 */
import {
  DESK_STORAGE_KEY,
  type PublicState,
} from './figureTypes';

/** 网关与页面同源；无论入口在 / 还是 /viewer/，API 根都稳定解析到 /api */
const API_ROOT = new URL('/api/', document.baseURI).toString();

export function apiUrl(path: string): string {
  return new URL(path.replace(/^\//, ''), API_ROOT).toString();
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function readJsonOrThrow(res: Response): Promise<any> {
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    /* 非 JSON 错误体 */
  }
  if (!res.ok) {
    throw new ApiError(res.status, body?.reason || body?.error || `HTTP ${res.status}`);
  }
  return body;
}

export async function fetchPublicState(): Promise<PublicState> {
  const res = await fetch(apiUrl('state'), { cache: 'no-store' });
  return readJsonOrThrow(res);
}

export interface ThumbFetchResult {
  blob: Blob;
  bytes: number;
  sha256: string | null;
}

/**
 * 取一张公开缩略图的真实字节。非 200（撤回 410 / 无权 404 / 未发布 409）抛 ApiError，
 * 调用方据此切换占位，绝不把错误响应当图片渲染。
 */
export async function fetchThumb(materialId: string): Promise<ThumbFetchResult> {
  const res = await fetch(apiUrl(`thumbs/${materialId}.png`), { cache: 'no-store' });
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    let info: any = null;
    try {
      info = await res.clone().json();
    } catch {
      /* ignore */
    }
    throw new ApiError(res.status, info?.reason || info?.error || `HTTP ${res.status}`);
  }
  const blob = await res.blob();
  return {
    blob,
    bytes: blob.size,
    sha256: res.headers.get('x-content-sha256'),
  };
}

export function placeholderUrl(): string {
  return apiUrl('placeholder.png');
}

/** 发布台本地草稿持久化（申报编号/裁剪/文字），与服务端权利状态分离 */
export function loadFigureDrafts(): Record<string, import('./figureTypes').FigureDraft> | null {
  try {
    const raw = localStorage.getItem(DESK_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, import('./figureTypes').FigureDraft>) : null;
  } catch {
    return null;
  }
}

export function saveFigureDrafts(drafts: Record<string, import('./figureTypes').FigureDraft>): void {
  try {
    localStorage.setItem(DESK_STORAGE_KEY, JSON.stringify(drafts));
  } catch {
    /* 存储不可用时退化为内存态 */
  }
}

export function clearFigureDrafts(): void {
  try {
    localStorage.removeItem(DESK_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}
