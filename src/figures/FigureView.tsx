/**
 * 受控配图的画布展示组件（发布台公开预览与访客窗口共用渲染逻辑）。
 *
 * 安全/语义要点：
 *  - 替代文字与图注一律以 React 文本子节点渲染（自动转义、保留字面值），
 *    公开侧不存在 input/select/textarea 等控件，文字不可能“变成控件”；
 *  - 图片字节经 fetch+blob 取得后绘制到 canvas，裁剪按百分比作用于源像素；
 *  - 无权/撤回/缺申报时绘制预取的占位图，文字说明仍然保留；
 *  - 每次成功绘制真实缩略图后回调 onPainted，供埋点计量出图时刻与字节。
 */
import { useEffect, useRef, type RefObject } from 'react';
import type { CropSpec } from '../core/figureTypes';
import type { PublicImageState } from '../core/usePublicImage';

interface FigureViewProps {
  image: PublicImageState;
  alt: string;
  caption: string;
  crop: CropSpec | null;
  expectedWidth: number;
  expectedHeight: number;
  onPainted?: (info: { materialId: string | null; bytes: number; sha256: string | null; fromCache: boolean }) => void;
  materialId: string | null;
  /** 画布节点引用导出，供验收读取真实像素 */
  canvasRef?: RefObject<HTMLCanvasElement | null>;
}

export default function FigureView({
  image,
  alt,
  caption,
  crop,
  expectedWidth,
  expectedHeight,
  onPainted,
  materialId,
  canvasRef,
}: FigureViewProps) {
  const innerRef = useRef<HTMLCanvasElement | null>(null);
  const ref = canvasRef ?? innerRef;
  const lastPainted = useRef<string>('');

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !image.url) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const img = new Image();
    img.onload = () => {
      canvas.width = expectedWidth;
      canvas.height = expectedHeight;
      ctx.clearRect(0, 0, expectedWidth, expectedHeight);
      if (crop && image.status === 'ready') {
        const sx = (crop.x / 100) * img.naturalWidth;
        const sy = (crop.y / 100) * img.naturalHeight;
        const sw = (crop.width / 100) * img.naturalWidth;
        const sh = (crop.height / 100) * img.naturalHeight;
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, expectedWidth, expectedHeight);
      } else {
        ctx.drawImage(img, 0, 0, expectedWidth, expectedHeight);
      }
      if (image.status === 'ready') {
        const stamp = `${materialId}:${image.sha256}:${image.fromCache}`;
        if (lastPainted.current !== stamp) {
          lastPainted.current = stamp;
          onPainted?.({ materialId, bytes: image.bytes, sha256: image.sha256, fromCache: image.fromCache });
        }
      }
    };
    img.src = image.url;
  }, [image, crop, expectedWidth, expectedHeight, materialId, onPainted, ref]);

  const blocked = image.status === 'blocked';
  return (
    <figure className={`figure-view ${blocked ? 'is-blocked' : ''} ${image.status === 'ready' ? 'is-ready' : ''}`}>
      <canvas
        ref={ref}
        width={expectedWidth}
        height={expectedHeight}
        role="img"
        /* aria-label 同样使用字面值，不经过任何控件 */
        aria-label={alt}
        data-status={image.status}
        data-material={materialId ?? ''}
      />
      <figcaption>
        <p className="figure-alt">{alt}</p>
        <p className="figure-caption">{caption}</p>
      </figcaption>
    </figure>
  );
}
