/**
 * 受控配图共享类型与常量。发布台与访客窗口共同引用，
 * 但访客窗口的 bundle 只会拿到 /api/state 的公开数据，
 * staff-only / undetermined 素材的任何字段都不会进入访客侧。
 */

export type MaterialRights = 'public' | 'staff-only' | 'undetermined';

export interface CropSpec {
  /** 相对原图的百分比坐标 0–100，裁剪框可编辑 */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PixelSample {
  name: string;
  x: number;
  y: number;
  r: number;
  g: number;
  b: number;
}

export interface ImageFileMeta {
  fileName: string;
  bytes: number;
  sha256: string;
  width: number;
  height: number;
  samples: PixelSample[];
}

export interface MaterialMeta {
  id: string;
  title: string;
  rights: MaterialRights;
  thumb: ImageFileMeta | null;
  master: ImageFileMeta;
}

export interface MaterialsManifest {
  thumbSize: { width: number; height: number };
  masterSize: { width: number; height: number };
  materials: Record<string, MaterialMeta>;
  placeholder: ImageFileMeta;
}

/** 发布包中的一条展签配图（服务端持久化的形态） */
export interface PublishedFigure {
  labelId: string;
  revisionId: string;
  materialId: string;
  crop: CropSpec | null;
  alt: string;
  caption: string;
}

export interface PublishedPackage {
  publishedAt: string;
  figures: PublishedFigure[];
}

/** /api/state 公开出口：catalog 只含 public 素材 */
export interface PublicState {
  revision: number;
  publishedAt: string | null;
  revoked: string[];
  catalog: { id: string; title: string }[];
  package: PublishedPackage | null;
}

/** 展签配图申报草稿（来稿只可用素材编号，裁剪与文字可编辑） */
export interface FigureDraft {
  /** 申报的素材编号；空串表示未申报，公开侧给占位 */
  materialId: string;
  crop: CropSpec | null;
  alt: string;
  caption: string;
}

export const PLACEHOLDER_ALT = '暂无批准图版';
export const PLACEHOLDER_CAPTION = '图版待补：该展签尚未取得可公开的配图';
export const DESK_STORAGE_KEY = 'library-label-desk:v2';

/** 撤回后画面切换占位的时限 */
export const REVOKE_PLACEHOLDER_LIMIT_MS = 500;
/** 冷开首幅正确缩略图出图时限 */
export const FIRST_IMAGE_LIMIT_MS = 1000;
/** 后续每次切换正确缩略图的出图时限 */
export const LATER_IMAGE_LIMIT_MS = 650;
/** 每轮浏览器实际收到的公开图片合计上限（450 KiB） */
export const ROUND_IMAGE_BUDGET_BYTES = 450 * 1024;

export function isMaterialId(value: string): boolean {
  return /^MAT-\d{3}$/.test(value);
}
