/**
 * 公开缩略图获取 hook（访客窗口与发布台公开预览共用）。
 * 只依赖公开 API，不含任何馆员令牌或馆内原图路径——
 * 访客窗口的 bundle 不会因此拉入馆员侧代码。
 *
 * 设计：
 *  1. fetch + blob + objectURL，精确计量实际收到字节与 sha256；
 *  2. 模块级缓存让“回看”同一素材零网络重传、零字节；
 *  3. 410/404/409 等权利错误显式落占位，错误响应不会被当图渲染；
 *  4. 占位图启动即预取，撤回切换不等待网络；
 *  5. 内部状态带 forMaterial 归属键，返回值按“当前请求键”派生，
 *     切换素材的瞬间立即回落到 loading/blocked，绝不把上一张图的
 *     ready 状态错配给新素材（避免测试与用户读到陈旧画面/像素）。
 */
import { useEffect, useRef, useState } from 'react';
import { ApiError, fetchThumb, placeholderUrl } from './figureApi.public';

export type ImageStatus = 'loading' | 'ready' | 'blocked' | 'error';

export interface PublicImageState {
  status: ImageStatus;
  url: string | null;
  /** 本次网络接收字节（缓存命中为 0） */
  bytes: number;
  sha256: string | null;
  fromCache: boolean;
  errorStatus: number | null;
}

interface InternalState extends PublicImageState {
  /** 该状态对应的素材归属键；与当前请求键不一致时不对外呈现 */
  forMaterial: string;
}

interface PublicCacheEntry {
  url: string;
  bytes: number;
  sha256: string | null;
}

const publicCache = new Map<string, PublicCacheEntry>();
let sessionPublicBytes = 0;
const sessionReceipts: { materialId: string; bytes: number; sha256: string | null; at: number }[] = [];

let placeholderObjectUrl: string | null = null;
let placeholderPromise: Promise<string> | null = null;

export function preloadPlaceholder(): Promise<string> {
  if (placeholderObjectUrl) return Promise.resolve(placeholderObjectUrl);
  if (!placeholderPromise) {
    placeholderPromise = fetch(placeholderUrl(), { cache: 'default' })
      .then((res) => res.blob())
      .then((blob) => {
        placeholderObjectUrl = URL.createObjectURL(blob);
        return placeholderObjectUrl;
      })
      .catch(() => placeholderUrl());
  }
  return placeholderPromise;
}

export function getSessionPublicBytes(): number {
  return sessionPublicBytes;
}

export function getSessionReceipts() {
  return [...sessionReceipts];
}

export function resetImageSession(): void {
  sessionPublicBytes = 0;
  sessionReceipts.length = 0;
  publicCache.clear();
}

export function getCachedMaterial(materialId: string): PublicCacheEntry | undefined {
  return publicCache.get(materialId);
}

const LOADING: PublicImageState = {
  status: 'loading',
  url: null,
  bytes: 0,
  sha256: null,
  fromCache: false,
  errorStatus: null,
};

/**
 * @param materialId 素材编号；null/空串表示未申报，直接占位
 * @param blocked 权利侧已知不可用（非 public / 已撤回 / 未进发布包），为 true 时不发请求
 */
export function usePublicImage(materialId: string | null, blocked: boolean): PublicImageState {
  // 占位与真实素材用不同归属键，互不串用
  const effectiveKey = !materialId || blocked ? `blocked:${materialId ?? ''}` : materialId;
  const [image, setImage] = useState<InternalState>({ ...LOADING, forMaterial: '__init__' });
  const seqRef = useRef(0);

  useEffect(() => {
    const seq = ++seqRef.current;
    let cancelled = false;

    async function resolve() {
      const phUrl = await preloadPlaceholder();
      if (cancelled) return;

      if (!materialId || blocked) {
        if (seq === seqRef.current) {
          setImage({ status: 'blocked', url: phUrl, bytes: 0, sha256: null, fromCache: false, errorStatus: null, forMaterial: effectiveKey });
        }
        return;
      }

      const hit = publicCache.get(materialId);
      if (hit) {
        if (seq === seqRef.current) {
          setImage({ status: 'ready', url: hit.url, bytes: 0, sha256: hit.sha256, fromCache: true, errorStatus: null, forMaterial: effectiveKey });
        }
        return;
      }

      try {
        const result = await fetchThumb(materialId);
        // 字节既已真实到达，无论组件是否已切走都先入缓存并计入实收（取消不抹掉已发生的接收）
        const url = URL.createObjectURL(result.blob);
        if (!publicCache.has(materialId)) {
          publicCache.set(materialId, { url, bytes: result.bytes, sha256: result.sha256 });
          sessionPublicBytes += result.bytes;
          sessionReceipts.push({ materialId, bytes: result.bytes, sha256: result.sha256, at: performance.now() });
        }
        if (cancelled) return;
        if (seq === seqRef.current) {
          setImage({ status: 'ready', url, bytes: result.bytes, sha256: result.sha256, fromCache: false, errorStatus: null, forMaterial: effectiveKey });
        }
      } catch (err) {
        if (cancelled) return;
        const status = err instanceof ApiError ? err.status : 0;
        if (seq === seqRef.current) {
          setImage({ status: 'blocked', url: phUrl, bytes: 0, sha256: null, fromCache: false, errorStatus: status, forMaterial: effectiveKey });
        }
      }
    }

    resolve();
    return () => {
      cancelled = true;
    };
    // effectiveKey 已涵盖 materialId/blocked 的变化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveKey]);

  // 归属键不匹配时回落为 loading/blocked，杜绝把旧素材的 ready 错配给新素材
  if (image.forMaterial !== effectiveKey) {
    if (effectiveKey.startsWith('blocked:')) {
      return { status: 'blocked', url: placeholderObjectUrl, bytes: 0, sha256: null, fromCache: false, errorStatus: null };
    }
    return LOADING;
  }
  const { forMaterial: _omit, ...rest } = image;
  void _omit;
  return rest;
}
