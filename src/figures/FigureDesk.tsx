/**
 * 发布台「受控配图与图注」面板。
 *
 * 来稿规则落地：
 *  - 只能按素材编号申报（下拉来自受控目录），不能填文件名或 URL；
 *  - 裁剪（百分比）、替代文字、图注均可编辑；申请值缺失（空编号）时公开侧给占位；
 *  - 同一素材可被多个展签引用，alt/caption 各自保存字面值、互不覆盖。
 *
 * 双视图：
 *  - 馆员视图：凭令牌查看馆内原图（含仅馆内/未定素材）与权利状态；
 *  - 公开预览：完全复刻访客窗口的服务端门控，只有当前修订发布包中
 *    权利为 public 且未撤回的素材才会取真实缩略图字节，其余落占位、文字保留。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LABELS } from '../data/labels';
import { cloneDefaultDrafts } from '../data/figureDrafts';
import {
  ApiError,
  clearFigureDrafts,
  fetchPublicState,
  loadFigureDrafts,
  saveFigureDrafts,
} from '../core/figureApi.public';
import {
  fetchStaffMaterials,
  publishFigures,
  resetDesk,
  revokeMaterial,
  STAFF_TOKEN_STORAGE,
  type StaffMaterialsResponse,
} from '../core/figureApi.staff';
import {
  type CropSpec,
  type FigureDraft,
  type PublicState,
} from '../core/figureTypes';
import { usePublicImage } from '../core/usePublicImage';
import { useStaffMaster } from '../core/useStaffMaster';
import FigureView from '../figures/FigureView';

const RIGHTS_LABEL: Record<string, string> = {
  public: '可公开',
  'staff-only': '仅馆内',
  undetermined: '来源未定',
};

interface FigureDeskProps {
  labelId: string;
  revisionId: string;
}

export default function FigureDesk({ labelId, revisionId }: FigureDeskProps) {
  const [token, setToken] = useState(() => {
    try {
      return localStorage.getItem(STAFF_TOKEN_STORAGE) || '';
    } catch {
      return '';
    }
  });
  const [tokenInput, setTokenInput] = useState(token);
  const [staffData, setStaffData] = useState<StaffMaterialsResponse | null>(null);
  const [publicState, setPublicState] = useState<PublicState | null>(null);
  const [gatewayOk, setGatewayOk] = useState(true);
  const [drafts, setDrafts] = useState<Record<string, FigureDraft>>(
    () => loadFigureDrafts() ?? cloneDefaultDrafts(),
  );
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [revokeSwapMs, setRevokeSwapMs] = useState<number | null>(null);
  const revokeAtRef = useRef<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const refreshPublic = useCallback(async () => {
    try {
      const next = await fetchPublicState();
      setPublicState((prev) => {
        if (prev) {
          const becameRevoked = next.revoked.filter((id) => !prev.revoked.includes(id));
          if (becameRevoked.length > 0) revokeAtRef.current = performance.now();
        }
        return next;
      });
      setGatewayOk(true);
    } catch {
      setGatewayOk(false);
    }
  }, []);

  const refreshStaff = useCallback(async () => {
    if (!token) {
      setStaffData(null);
      return;
    }
    try {
      const data = await fetchStaffMaterials();
      setStaffData(data);
      setNotice(null);
    } catch (err) {
      setStaffData(null);
      setNotice({ kind: 'err', text: err instanceof ApiError ? `馆员目录读取失败：${err.message}` : '馆员目录读取失败' });
    }
  }, [token]);

  useEffect(() => {
    refreshPublic();
    const timer = setInterval(refreshPublic, 250);
    return () => clearInterval(timer);
  }, [refreshPublic]);

  useEffect(() => {
    refreshStaff();
  }, [refreshStaff]);

  useEffect(() => {
    saveFigureDrafts(drafts);
  }, [drafts]);

  const draft = drafts[labelId] ?? { materialId: '', crop: null, alt: '', caption: '' };
  const manifest = staffData?.manifest ?? null;
  const materials = useMemo(() => Object.values(manifest?.materials ?? {}), [manifest]);
  const selectedMaterial = draft.materialId ? manifest?.materials[draft.materialId] ?? null : null;
  const masterFileName = selectedMaterial?.master.fileName ?? null;
  const staffImage = useStaffMaster(token && masterFileName ? masterFileName : null);

  // 公开预览：与访客窗口同一套服务端门控
  const pkgFigure = publicState?.package?.figures.find((f) => f.labelId === labelId) ?? null;
  const revokedSet = useMemo(() => new Set(publicState?.revoked ?? []), [publicState?.revoked]);
  const catalogIds = useMemo(() => new Set((publicState?.catalog ?? []).map((c) => c.id)), [publicState?.catalog]);
  const publicBlocked =
    !pkgFigure ||
    revokedSet.has(pkgFigure.materialId) ||
    (pkgFigure.materialId !== '' && !catalogIds.has(pkgFigure.materialId));
  const publicImage = usePublicImage(publicBlocked ? null : pkgFigure?.materialId ?? null, publicBlocked);

  useEffect(() => {
    if (revokeAtRef.current !== null && publicImage.status === 'blocked') {
      setRevokeSwapMs(performance.now() - revokeAtRef.current);
      revokeAtRef.current = null;
    }
  }, [publicImage.status]);

  function patchDraft(patch: Partial<FigureDraft>) {
    setDrafts((prev) => ({
      ...prev,
      [labelId]: { ...(prev[labelId] ?? { materialId: '', crop: null, alt: '', caption: '' }), ...patch },
    }));
  }

  function patchCrop(patch: Partial<CropSpec>) {
    const current = draft.crop ?? { x: 0, y: 0, width: 100, height: 100 };
    patchDraft({ crop: { ...current, ...patch } });
  }

  async function handleSaveToken() {
    try {
      localStorage.setItem(STAFF_TOKEN_STORAGE, tokenInput);
    } catch {
      /* ignore */
    }
    setToken(tokenInput);
  }

  async function handlePublish() {
    try {
      const bindings = LABELS.map((l) => ({ labelId: l.id, revisionId: l.id === labelId ? revisionId : 'r1' }));
      const figures = LABELS.map((l) => drafts[l.id] ?? { materialId: '', crop: null, alt: '', caption: '' });
      const result = await publishFigures(figures, bindings);
      setNotice({ kind: 'ok', text: `已发布修订 r${result.revision}，共 ${figures.length} 条展签配图` });
      await refreshPublic();
    } catch (err) {
      setNotice({ kind: 'err', text: err instanceof ApiError ? `发布被网关拒绝：${err.message}` : '发布失败' });
    }
  }

  async function handleRevoke() {
    if (!draft.materialId) {
      setNotice({ kind: 'err', text: '当前展签未申报素材编号，无可撤回对象' });
      return;
    }
    try {
      const result = await revokeMaterial(draft.materialId);
      setNotice({ kind: 'ok', text: `素材 ${draft.materialId} 已撤回（撤回表：${result.revoked.join(', ')}）` });
      revokeAtRef.current = performance.now();
      await refreshPublic();
    } catch (err) {
      setNotice({ kind: 'err', text: err instanceof ApiError ? `撤回失败：${err.message}` : '撤回失败' });
    }
  }

  async function handleReset() {
    try {
      await resetDesk();
      setDrafts(cloneDefaultDrafts());
      clearFigureDrafts();
      setNotice({ kind: 'ok', text: '网关权利状态与本地草稿已重置' });
      await refreshPublic();
    } catch (err) {
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : '重置失败' });
    }
  }

  const rightsOf = (id: string) => manifest?.materials[id]?.rights;
  const isRevoked = (id: string) => Boolean(publicState?.revoked.includes(id));

  return (
    <section className="panel figure-desk" id="figure-desk">
      <h2>受控配图与图注</h2>

      <div className="token-row">
        <label>
          馆员令牌
          <input
            type="password"
            value={tokenInput}
            placeholder="输入馆员令牌以查看馆内原图"
            onChange={(e) => setTokenInput(e.target.value)}
          />
        </label>
        <button type="button" onClick={handleSaveToken}>保存令牌</button>
        <span className={`gateway-dot ${gatewayOk ? 'on' : 'off'}`}>
          网关{gatewayOk ? '已连接' : '未连接（公开门控不可用）'}
        </span>
      </div>

      <div className="figure-grid">
        <div className="figure-form">
          <h3>来稿申报（仅素材编号）</h3>
          <label>
            素材编号
            <select value={draft.materialId} onChange={(e) => patchDraft({ materialId: e.target.value })}>
              <option value="">（未申报 — 公开侧给占位）</option>
              {materials.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id} · {m.title} · {RIGHTS_LABEL[m.rights] ?? m.rights}
                  {isRevoked(m.id) ? ' · 已撤回' : ''}
                </option>
              ))}
              {!manifest && draft.materialId && <option value={draft.materialId}>{draft.materialId}（目录加载中）</option>}
            </select>
          </label>
          {selectedMaterial && (
            <p className={`rights-badge rights-${selectedMaterial.rights}`}>
              权利状态：{RIGHTS_LABEL[selectedMaterial.rights]}
              {isRevoked(selectedMaterial.id) ? ' ｜已撤回' : ''}
              ｜原图 {selectedMaterial.master.fileName}（{selectedMaterial.master.bytes} 字节，仅馆员可取）
              {selectedMaterial.thumb
                ? ` ｜公开缩略图 ${selectedMaterial.thumb.bytes} 字节`
                : ' ｜无公开缩略图'}
            </p>
          )}

          <fieldset className="crop-box">
            <legend>裁剪（相对原图百分比，可编辑）</legend>
            {(['x', 'y', 'width', 'height'] as const).map((key) => (
              <label key={key}>
                {key}
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  value={draft.crop ? draft.crop[key] : key === 'width' || key === 'height' ? 100 : 0}
                  onChange={(e) => patchCrop({ [key]: Number(e.target.value) } as Partial<CropSpec>)}
                />
              </label>
            ))}
            <button type="button" onClick={() => patchDraft({ crop: null })}>清除裁剪</button>
          </fieldset>

          <label className="text-field">
            替代文字（alt，字面值保留）
            <textarea rows={2} value={draft.alt} onChange={(e) => patchDraft({ alt: e.target.value })} />
          </label>
          <label className="text-field">
            图注（caption，字面值保留）
            <textarea rows={2} value={draft.caption} onChange={(e) => patchDraft({ caption: e.target.value })} />
          </label>

          <div className="figure-actions">
            <button id="figure-publish" type="button" onClick={handlePublish}>发布全部展签配图</button>
            <button id="figure-revoke" type="button" onClick={handleRevoke} disabled={!draft.materialId}>
              撤回当前素材
            </button>
            <button type="button" onClick={handleReset}>重置权利状态</button>
          </div>
          {notice && <p className={`figure-notice ${notice.kind}`}>{notice.text}</p>}
        </div>

        <div className="figure-previews">
          <div className="staff-preview">
            <h3>馆员视图 · 原图</h3>
            {!token ? (
              <p className="muted">保存馆员令牌后在此查看馆内原图（不对访客传输）。</p>
            ) : !masterFileName ? (
              <p className="muted">当前展签未申报素材编号。</p>
            ) : staffImage.status === 'ready' && staffImage.url ? (
              <img className="master-img" src={staffImage.url} alt={`馆内原图 ${masterFileName}`} />
            ) : (
              <p className="muted">馆内原图加载中…</p>
            )}
          </div>

          <div className="public-preview-figure">
            <h3>公开预览 · 与访客窗口同门控</h3>
            {!gatewayOk || !publicState ? (
              <p className="muted">等待网关公开状态…</p>
            ) : !pkgFigure ? (
              <p className="muted">当前修订尚未发布本展签配图。</p>
            ) : (
              <>
                <FigureView
                  image={publicImage}
                  materialId={publicBlocked ? null : pkgFigure.materialId}
                  alt={pkgFigure.alt}
                  caption={pkgFigure.caption}
                  crop={pkgFigure.crop}
                  expectedWidth={320}
                  expectedHeight={166}
                  canvasRef={canvasRef}
                />
                <p className="muted">
                  发布包素材：{pkgFigure.materialId || '（空编号）'}
                  ｜状态：{publicBlocked ? '占位（无权/撤回/未定/缺失）' : '真实批准缩略图'}
                  {revokeSwapMs !== null && ` ｜撤回换占位实测 ${revokeSwapMs.toFixed(1)} ms（限 500）`}
                </p>
              </>
            )}
          </div>
        </div>
      </div>

      <FigureDeskState
        labelId={labelId}
        drafts={drafts}
        publicState={publicState}
        rightsOf={rightsOf}
        isRevoked={isRevoked}
      />
    </section>
  );
}

/** 把配图面板的完整状态挂到 window.__figureDeskState，供 860×680 自动化核对 */
function FigureDeskState({
  labelId,
  drafts,
  publicState,
  rightsOf,
  isRevoked,
}: {
  labelId: string;
  drafts: Record<string, FigureDraft>;
  publicState: PublicState | null;
  rightsOf: (id: string) => string | undefined;
  isRevoked: (id: string) => boolean;
}) {
  useEffect(() => {
    (window as unknown as { __figureDeskState: unknown }).__figureDeskState = () => ({
      currentLabel: labelId,
      drafts,
      draftRights: Object.fromEntries(
        Object.entries(drafts).map(([id, d]) => [id, { materialId: d.materialId, rights: d.materialId ? rightsOf(d.materialId) ?? null : null, revoked: d.materialId ? isRevoked(d.materialId) : false }]),
      ),
      gateway: publicState
        ? {
            revision: publicState.revision,
            revoked: publicState.revoked,
            catalog: publicState.catalog,
            packageFigures: publicState.package?.figures ?? [],
          }
        : null,
    });
  });
  return null;
}
