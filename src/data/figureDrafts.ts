/**
 * 受控配图的初始来稿草稿。
 * 来稿只能填写“素材编号”，不含任何文件名/URL；裁剪与替代文字、图注可编辑。
 * 场景覆盖：
 *  - L1/L2/L3 分别申报三张当前可公开的批准图号；
 *  - L6 与 L1 引用同一素材 MAT-001，但保留各自独立的替代文字与图注（字面值互不覆盖）；
 *  - L4 申报仅有馆内权利的 MAT-004，L5 申报来源未定的 MAT-005：公开侧只能落占位；
 *  - 空编号（''）表示申请值缺失，同样落占位且不发起任何图片请求。
 */
import type { FigureDraft } from '../core/figureTypes';

export const DEFAULT_FIGURE_DRAFTS: Record<string, FigureDraft> = {
  L1: {
    materialId: 'MAT-001',
    crop: null,
    alt: '替代文字 L1：梨木活字的纸面纹理特写',
    caption: '图注 L1：清刻本梨木活字，纸面可见细密纤维纹理。',
  },
  L2: {
    materialId: 'MAT-002',
    crop: null,
    alt: '替代文字 L2：线装书脊布面微距',
    caption: '图注 L2：传统线装装帧，布脊压痕清晰可辨。',
  },
  L3: {
    materialId: 'MAT-003',
    crop: null,
    alt: '替代文字 L3：馆藏朱文章印蜕',
    caption: '图注 L3：馆藏印章印蜕选页，朱色沉着。',
  },
  L4: {
    materialId: 'MAT-004',
    crop: null,
    alt: '替代文字 L4：馆内展柜整页图录',
    caption: '图注 L4：馆内图录（仅馆内权利，公开窗口不显示图版）。',
  },
  L5: {
    materialId: 'MAT-005',
    crop: null,
    alt: '替代文字 L5：来源待核捐赠照片',
    caption: '图注 L5：捐赠照片来源未定，图版暂不公开。',
  },
  L6: {
    materialId: 'MAT-001',
    crop: { x: 10, y: 12, width: 55, height: 70 },
    alt: '替代文字 L6：同一纸纹素材在编辑者题签中的独立说明',
    caption: '图注 L6：编辑者题签引用同批纸纹，说明文字由本展签自行撰写。',
  },
};

/** 深拷贝默认草稿，避免编辑时污染常量 */
export function cloneDefaultDrafts(): Record<string, FigureDraft> {
  return JSON.parse(JSON.stringify(DEFAULT_FIGURE_DRAFTS)) as Record<string, FigureDraft>;
}
