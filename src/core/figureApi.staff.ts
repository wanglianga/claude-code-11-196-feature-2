/**
 * 馆员 API 客户端（仅发布台引用）。
 * 所有请求统一带 X-Staff-Token；本模块不会被访客窗口的依赖闭包引用，
 * 因此馆员接口路径与令牌机制不会出现在访客 bundle 中。
 */
import { type FigureDraft, type MaterialsManifest, type PublicState } from './figureTypes';
import { apiUrl, readJsonOrThrow } from './figureApi.public';

export { ApiError } from './figureApi.public';

/** 馆员令牌的本地存储键：本常量仅存在于馆员模块，不进入访客 bundle */
export const STAFF_TOKEN_STORAGE = 'library-label-desk:staff-token';

function staffToken(): string {
  try {
    return localStorage.getItem(STAFF_TOKEN_STORAGE) || '';
  } catch {
    return '';
  }
}

function staffHeaders(extra: HeadersInit = {}): HeadersInit {
  return { 'X-Staff-Token': staffToken(), ...extra };
}

export interface StaffMaterialsResponse {
  manifest: MaterialsManifest;
  revoked: string[];
  package: PublicState['package'];
  revision: number;
}

export async function fetchStaffMaterials(): Promise<StaffMaterialsResponse> {
  const res = await fetch(apiUrl('materials'), { cache: 'no-store', headers: staffHeaders() });
  return readJsonOrThrow(res);
}

export function staffMasterUrl(fileName: string): string {
  return apiUrl(`staff/masters/${encodeURIComponent(fileName)}`);
}

export function staffThumbUrl(materialId: string): string {
  return apiUrl(`staff/thumbs/${materialId}.png`);
}

export async function publishFigures(
  figures: FigureDraft[],
  bindings: { labelId: string; revisionId: string }[],
): Promise<{ revision: number }> {
  const payload = {
    figures: figures.map((f, i) => ({
      labelId: bindings[i]?.labelId ?? '',
      revisionId: bindings[i]?.revisionId ?? '',
      materialId: f.materialId,
      crop: f.crop,
      alt: f.alt,
      caption: f.caption,
    })),
  };
  const res = await fetch(apiUrl('desk/publish'), {
    method: 'POST',
    headers: staffHeaders({ 'content-type': 'application/json' }),
    cache: 'no-store',
    body: JSON.stringify(payload),
  });
  return readJsonOrThrow(res);
}

export async function revokeMaterial(materialId: string): Promise<{ revoked: string[] }> {
  const res = await fetch(apiUrl('desk/revoke'), {
    method: 'POST',
    headers: staffHeaders({ 'content-type': 'application/json' }),
    cache: 'no-store',
    body: JSON.stringify({ materialId }),
  });
  return readJsonOrThrow(res);
}

export async function resetDesk(): Promise<void> {
  const res = await fetch(apiUrl('desk/reset'), {
    method: 'POST',
    headers: staffHeaders(),
    cache: 'no-store',
  });
  await readJsonOrThrow(res);
}
