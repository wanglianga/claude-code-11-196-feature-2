/**
 * 馆员侧原图 hook：仅发布台引用。
 * 必须经带 X-Staff-Token 的 fetch，<img src> 无法自定义请求头，故同样走 blob。
 * 该模块（及其依赖的馆员 API）不会被访客窗口 bundle 引用。
 */
import { useEffect, useState } from 'react';
import { ApiError } from './figureApi.public';
import { staffMasterUrl } from './figureApi.staff';
import type { ImageStatus } from './usePublicImage';

const staffCache = new Map<string, string>();

export function useStaffMaster(fileName: string | null): { status: ImageStatus; url: string | null } {
  const [state, setState] = useState<{ status: ImageStatus; url: string | null }>({ status: 'loading', url: null });

  useEffect(() => {
    let cancelled = false;
    if (!fileName) {
      setState({ status: 'blocked', url: null });
      return undefined;
    }
    const hit = staffCache.get(fileName);
    if (hit) {
      setState({ status: 'ready', url: hit });
      return undefined;
    }
    fetch(staffMasterUrl(fileName), { cache: 'no-store' })
      .then((res) => {
        if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`);
        return res.blob();
      })
      .then((blob) => {
        if (cancelled) return;
        const url = URL.createObjectURL(blob);
        staffCache.set(fileName, url);
        setState({ status: 'ready', url });
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'error', url: null });
      });
    return () => {
      cancelled = true;
    };
  }, [fileName]);

  return state;
}
