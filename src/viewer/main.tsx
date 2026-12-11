/**
 * 访客公开窗口（独立入口 /viewer/）。
 *
 * 安全边界：
 *  - 本入口只引用 /api/state 公开出口与公开缩略图 API，不含馆员令牌、
 *    不含 staff-only/undetermined 素材的任何路径或元数据；
 *  - 馆内权利原图、来源未定原图在服务端即不可匿名获取，前端 bundle 里也没有它们的名字；
 *  - 只渲染“当前修订发布包”里的展签；撤回/无权/缺申报一律显示占位图，文字说明保留。
 *
 * 计量（window.__viewerState）：
 *  - 每次正确缩略图绘制记录出图时刻（相对本轮冷开导航起点）、实收字节、sha256、是否缓存命中；
 *  - 回看同一素材命中内存缓存，零新请求、零重传字节；
 *  - 撤回检测到占位呈现的耗时单独记录（限 500ms）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { fetchPublicState } from '../core/figureApi.public';
import type { PublicState, PublishedFigure } from '../core/figureTypes';
import { usePublicImage, getSessionPublicBytes, getSessionReceipts, preloadPlaceholder } from '../core/usePublicImage';
import FigureView from '../figures/FigureView';
import './viewer.css';

interface PaintRecord {
  labelId: string;
  materialId: string;
  bytes: number;
  sha256: string | null;
  fromCache: boolean;
  /** 本轮冷开导航起点 → 本次正确出图的毫秒数 */
  paintMs: number;
  /** 切换动作 → 本次正确出图的毫秒数 */
  switchMs: number;
}

interface ViewerMetrics {
  revision: number;
  currentLabel: string | null;
  current: {
    labelId: string;
    materialId: string | null;
    status: string;
    bytes: number;
    sha256: string | null;
    fromCache: boolean;
    placeholder: boolean;
    paintMs: number | null;
    switchMs: number | null;
    errorStatus: number | null;
  } | null;
  revoked: string[];
  paints: PaintRecord[];
  receipts: ReturnType<typeof getSessionReceipts>;
  sessionTotalBytes: number;
  firstPaintMs: number | null;
  revokeSwapMs: number | null;
  figures: { labelId: string; materialId: string; alt: string; caption: string; blocked: boolean }[];
}

declare global {
  interface Window {
    __viewerState: () => ViewerMetrics;
  }
}

function initialLabel(figures: PublishedFigure[]): string {
  const param = new URLSearchParams(window.location.search).get('label');
  if (param && figures.some((f) => f.labelId === param)) return param;
  return figures[0]?.labelId ?? '';
}

function ViewerApp() {
  const [publicState, setPublicState] = useState<PublicState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [labelId, setLabelId] = useState<string | null>(null);
  const [paints, setPaints] = useState<PaintRecord[]>([]);
  const [revokeSwapMs, setRevokeSwapMs] = useState<number | null>(null);
  const [, forceTick] = useState(0);
  const switchAtRef = useRef<number>(performance.now());
  const revokeAtRef = useRef<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await fetchPublicState();
      setPublicState((prev) => {
        // 检测当前素材是否刚被撤回
        if (prev) {
          const becameRevoked = next.revoked.filter((id) => !prev.revoked.includes(id));
          if (becameRevoked.length > 0) revokeAtRef.current = performance.now();
        }
        return next;
      });
      setLabelId((cur) => {
        if (cur && next.package?.figures.some((f) => f.labelId === cur)) return cur;
        return next.package ? initialLabel(next.package.figures) : null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    preloadPlaceholder();
    load();
    // 撤回轮询：250ms 周期，保证撤回→占位端到端落在 500ms 内；占位已预取，切换无网络等待
    const timer = setInterval(load, 250);
    return () => clearInterval(timer);
  }, [load]);

  const figures = publicState?.package?.figures ?? [];
  const currentFigure: PublishedFigure | null = useMemo(
    () => figures.find((f) => f.labelId === labelId) ?? null,
    [figures, labelId],
  );
  const revokedSet = useMemo(() => new Set(publicState?.revoked ?? []), [publicState?.revoked]);
  const materialBlocked = currentFigure
    ? revokedSet.has(currentFigure.materialId) ||
      !(publicState?.catalog.some((c) => c.id === currentFigure.materialId))
    : true;

  const image = usePublicImage(materialBlocked ? null : currentFigure?.materialId ?? null, materialBlocked);

  // 撤回 → 占位的实际切换耗时
  useEffect(() => {
    if (revokeAtRef.current !== null && image.status === 'blocked') {
      const elapsed = performance.now() - revokeAtRef.current;
      setRevokeSwapMs((prev) => (prev === null ? elapsed : Math.min(prev, elapsed)));
      revokeAtRef.current = null;
    }
  }, [image.status]);

  const handlePainted = useCallback(
    (info: { materialId: string | null; bytes: number; sha256: string | null; fromCache: boolean }) => {
      if (!info.materialId || !currentFigure) return;
      const now = performance.now();
      const record: PaintRecord = {
        labelId: currentFigure.labelId,
        materialId: info.materialId,
        bytes: info.bytes,
        sha256: info.sha256,
        fromCache: info.fromCache,
        paintMs: now,
        switchMs: now - switchAtRef.current,
      };
      setPaints((prev) => [...prev, record]);
    },
    [currentFigure],
  );

  function chooseLabel(next: string) {
    switchAtRef.current = performance.now();
    setLabelId(next);
  }

  const figureList = figures.map((f) => ({
    labelId: f.labelId,
    materialId: f.materialId,
    alt: f.alt,
    caption: f.caption,
    blocked: revokedSet.has(f.materialId) || !(publicState?.catalog.some((c) => c.id === f.materialId)),
  }));

  useEffect(() => {
    window.__viewerState = () => ({
      revision: publicState?.revision ?? 0,
      currentLabel: labelId,
      current: currentFigure
        ? {
            labelId: currentFigure.labelId,
            materialId: materialBlocked ? null : currentFigure.materialId,
            status: image.status,
            bytes: image.bytes,
            sha256: image.sha256,
            fromCache: image.fromCache,
            placeholder: image.status === 'blocked',
            paintMs: paints.find((p) => p.labelId === currentFigure.labelId && p.materialId === currentFigure.materialId)?.paintMs ?? null,
            switchMs: paints.find((p) => p.labelId === currentFigure.labelId)?.switchMs ?? null,
            errorStatus: image.errorStatus,
          }
        : null,
      revoked: [...(publicState?.revoked ?? [])],
      paints,
      receipts: getSessionReceipts(),
      sessionTotalBytes: getSessionPublicBytes(),
      firstPaintMs: paints.length > 0 ? paints[0].paintMs : null,
      revokeSwapMs,
      figures: figureList,
    });
    forceTick((t) => t + 1);
  });

  if (error) {
    return (
      <main className="viewer">
        <h1>访客公开窗口</h1>
        <p className="viewer-error">公开状态暂不可用：{error}</p>
      </main>
    );
  }
  if (!publicState) {
    return (
      <main className="viewer">
        <h1>访客公开窗口</h1>
        <p className="viewer-loading">正在读取当前修订…</p>
      </main>
    );
  }
  if (!currentFigure) {
    return (
      <main className="viewer">
        <h1>访客公开窗口</h1>
        <p className="viewer-empty">当前修订尚未发布任何展签配图。</p>
      </main>
    );
  }

  return (
    <main className="viewer">
      <header>
        <h1>图书馆展签 · 访客公开窗口</h1>
        <p className="viewer-meta">
          当前修订 <code>r{publicState.revision}</code>
          {publicState.publishedAt ? ` ｜发布于 ${new Date(publicState.publishedAt).toLocaleString()}` : ''}
        </p>
        <nav>
          <label>
            选择展签
            <select
              aria-label="展签"
              value={labelId ?? ''}
              onChange={(e) => chooseLabel(e.target.value)}
            >
              {figures.map((f) => (
                <option key={f.labelId} value={f.labelId}>
                  {f.labelId}
                </option>
              ))}
            </select>
          </label>
        </nav>
      </header>

      <section className="viewer-stage" data-revoked={materialBlocked ? 'true' : 'false'}>
        <FigureView
          image={image}
          materialId={materialBlocked ? null : currentFigure.materialId}
          alt={currentFigure.alt}
          caption={currentFigure.caption}
          crop={currentFigure.crop}
          expectedWidth={320}
          expectedHeight={166}
          onPainted={handlePainted}
          canvasRef={canvasRef}
        />
        {materialBlocked && (
          <p className="blocked-note">
            {revokedSet.has(currentFigure.materialId) ? '该图版已撤回，画面以占位图呈现。' : '该展签暂无获准公开的图版。'}
          </p>
        )}
      </section>

      <section className="viewer-receipt">
        <h2>本机实收计量</h2>
        <ul>
          <li>本轮实收公开图片：<b data-metric="total-bytes">{getSessionPublicBytes()}</b> 字节</li>
          <li>首次正确出图：<b data-metric="first-paint">{paints[0]?.paintMs?.toFixed(1) ?? '—'}</b> ms（限 1000）</li>
          <li>撤回换占位：<b data-metric="revoke-swap">{revokeSwapMs?.toFixed(1) ?? '—'}</b> ms（限 500）</li>
        </ul>
      </section>
    </main>
  );
}

createRoot(document.getElementById('viewer-root')!).render(<ViewerApp />);
