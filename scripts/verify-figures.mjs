/**
 * 受控配图验收脚本（Playwright + 860×680 Chromium）。
 *
 * 网络条件（CDP 精确模拟）：下行 700 KiB/s、往返 100 ms。
 *
 * 覆盖验收点：
 *  第一轮（单图即走）：冷开只打开一张批准图的展签后退出，记录首幅实收量与首次正确出图时间（≤1s）。
 *  第二轮（连看不同图）：冷开连续打开引用三个不同批准图号的展签，再回看第一幅，
 *    记录后续各次出图等待（≤650ms）、回看是否零重传；本轮公开图片合计 ≤450KiB。
 *  像素与图注：浏览器 canvas 真实像素逐点比对 manifest 真值；alt/图注字面值正确，
 *    同图不同展签（L1/L6 共用 MAT-001）各用各的说明；公开画面无任何控件。
 *  权利门控：同名馆内原图、仅馆内/未定素材对访客零字节（401/404，且访客根本不发起请求）。
 *  撤回：旧页面 500ms 内换占位且文字保留；旧页重入与新会话均为占位；
 *    撤回之后新发起的请求取不回素材（410）。
 *
 * 用法：先 npm run build，再 npm run verify:figures（脚本自行启停网关）。
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8091);
const BASE = `http://127.0.0.1:${PORT}/`;
const VIEWPORT = { width: 860, height: 680 };
const STAFF_TOKEN = 'staff-token-demo-2026';
const THROUGHPUT = 700 * 1024; // 700 KiB/s
const RTT_MS = 100;
const LIMITS = { firstMs: 1000, laterMs: 650, roundBytes: 450 * 1024, revokeSwapMs: 500 };

const manifest = JSON.parse(await readFile(resolve(ROOT, 'server/materials.manifest.json'), 'utf8'));

const report = {
  network: { viewport: VIEWPORT, downloadBytesPerSec: THROUGHPUT, rttMs: RTT_MS },
  rounds: [],
  rights: [],
  pixels: [],
  captions: [],
  revocation: null,
  bundleAudit: null,
  pass: true,
  failures: [],
};

function ok(condition, message) {
  if (!condition) {
    report.pass = false;
    report.failures.push(message);
    console.error(`  ✗ ${message}`);
  } else {
    console.log(`  ✓ ${message}`);
  }
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function startGateway() {
  return new Promise((resolveStart, rejectStart) => {
    const child = spawn(process.execPath, ['server/gateway.mjs'], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(PORT), DATA_DIR: resolve(ROOT, 'server/data-verify') },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    let settled = false;
    const timer = setInterval(async () => {
      try {
        const r = await fetch(`${BASE}healthz`);
        if (r.ok && !settled) {
          settled = true;
          clearInterval(timer);
          resolveStart(child);
        }
      } catch {
        /* 未就绪 */
      }
    }, 150);
    child.on('exit', (code) => {
      if (!settled) rejectStart(new Error(`gateway exited ${code}`));
    });
    setTimeout(() => {
      if (!settled) {
        settled = true;
        clearInterval(timer);
        rejectStart(new Error('gateway start timeout'));
      }
    }, 15000);
  });
}

async function staffApi(path, body) {
  const res = await fetch(new URL(path, BASE), {
    method: 'POST',
    headers: { 'X-Staff-Token': STAFF_TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  return res.json();
}

async function resetRights() {
  await staffApi('api/desk/reset', {});
}

/** 默认申报（与 src/data/figureDrafts.ts 保持一致的验收基线） */
const DEFAULT_FIGURES = [
  { labelId: 'L1', revisionId: 'r1', materialId: 'MAT-001', crop: null, alt: '替代文字 L1：梨木活字的纸面纹理特写', caption: '图注 L1：清刻本梨木活字，纸面可见细密纤维纹理。' },
  { labelId: 'L2', revisionId: 'r1', materialId: 'MAT-002', crop: null, alt: '替代文字 L2：线装书脊布面微距', caption: '图注 L2：传统线装装帧，布脊压痕清晰可辨。' },
  { labelId: 'L3', revisionId: 'r1', materialId: 'MAT-003', crop: null, alt: '替代文字 L3：馆藏朱文章印蜕', caption: '图注 L3：馆藏印章印蜕选页，朱色沉着。' },
  { labelId: 'L4', revisionId: 'r1', materialId: 'MAT-004', crop: null, alt: '替代文字 L4：馆内展柜整页图录', caption: '图注 L4：馆内图录（仅馆内权利，公开窗口不显示图版）。' },
  { labelId: 'L5', revisionId: 'r1', materialId: 'MAT-005', crop: null, alt: '替代文字 L5：来源待核捐赠照片', caption: '图注 L5：捐赠照片来源未定，图版暂不公开。' },
  { labelId: 'L6', revisionId: 'r1', materialId: 'MAT-001', crop: { x: 10, y: 12, width: 55, height: 70 }, alt: '替代文字 L6：同一纸纹素材在编辑者题签中的独立说明', caption: '图注 L6：编辑者题签引用同批纸纹，说明文字由本展签自行撰写。' },
];

/** 新建带节流的冷开会话 */
async function coldContext(browser) {
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  const session = await context.newCDPSession(page);
  await session.send('Network.enable');
  await session.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: RTT_MS,
    downloadThroughput: THROUGHPUT,
    uploadThroughput: THROUGHPUT,
  });
  // 访客窗口实际收到的图片响应流水
  const imageResponses = [];
  const blockedResponses = [];
  // request 事件同步触发，是“是否真的发起过请求”的权威计数（不受 body() 异步回填影响）
  const thumbRequests = [];
  page.on('request', (req) => {
    const u = req.url();
    if (u.includes('/api/thumbs/')) thumbRequests.push(u);
  });
  page.on('response', async (res) => {
    const u = res.url();
    if (u.includes('/api/thumbs/')) {
      const entry = { url: u, status: res.status(), bytes: 0, sha256: null };
      if (res.ok) {
        try {
          const buf = Buffer.from(await res.body());
          entry.bytes = buf.length;
          entry.sha256 = sha256(buf);
        } catch {
          /* ignore */
        }
      }
      (res.ok ? imageResponses : blockedResponses).push(entry);
    }
  });
  // 任何馆内/未定原图路径都不应该在访客窗口出现
  const forbiddenHits = [];
  page.on('request', (req) => {
    const u = req.url();
    if (/\/api\/staff\/|masters\/|image-[34]\.png|MAT-00[45]/.test(u)) forbiddenHits.push(u);
  });
  return { context, page, imageResponses, blockedResponses, forbiddenHits, thumbRequests };
}

/** 等待当前展签满足可序列化条件（Playwright 参数不能传函数） */
async function waitCurrent(page, cond) {
  await page.waitForFunction((want) => {
    const s = window.__viewerState?.();
    const c = s?.current;
    if (!c) return false;
    if (want.status && c.status !== want.status) return false;
    if (want.materialId !== undefined && c.materialId !== want.materialId) return false;
    if (want.placeholder !== undefined && c.placeholder !== want.placeholder) return false;
    if (want.fromCache !== undefined && c.fromCache !== want.fromCache) return false;
    return true;
  }, cond);
  return page.evaluate(() => window.__viewerState());
}

/** 等待目标素材已完成 canvas 绘制（onPainted 之后），避免在 img.onload 前读到旧像素 */
async function waitPainted(page, materialId) {
  await page.waitForFunction((mat) => {
    const s = window.__viewerState?.();
    return Boolean(s?.paints.some((p) => p.materialId === mat));
  }, materialId);
}

/** 读取 canvas 在指定坐标的真实 RGB */
async function canvasSamples(page, samples) {
  return page.evaluate((pts) => {
    const canvas = document.querySelector('.viewer-stage canvas');
    const ctx = canvas.getContext('2d');
    return pts.map((p) => {
      const d = ctx.getImageData(p.x, p.y, 1, 1).data;
      return { name: p.name, x: p.x, y: p.y, r: d[0], g: d[1], b: d[2] };
    });
  }, samples);
}

function sameSamples(actual, expected) {
  return expected.every((e) => {
    const a = actual.find((x) => x.name === e.name);
    return a && a.r === e.r && a.g === e.g && a.b === e.b;
  });
}

const gateway = await startGateway();
console.log('网关已启动，开始受控配图验收');

try {
  await resetRights();

  // ---------- 前置：经发布台 UI 完成一次真实发布 ----------
  console.log('\n== 前置：发布台 UI 发布 ==');
  {
    const browser = await chromium.launch({ headless: true });
    const ctx = await browser.newContext({ viewport: VIEWPORT });
    const page = await ctx.newPage();
    await page.goto(BASE);
    await page.waitForSelector('#figure-desk');
    await page.fill('.token-row input[type=password]', STAFF_TOKEN);
    await page.click('.token-row button');
    await page.waitForFunction(() => window.__figureDeskState().gateway !== null);
    await page.click('#figure-publish');
    await page.waitForFunction(() => window.__figureDeskState().gateway.revision >= 1);
    const desk = await page.evaluate(() => window.__figureDeskState());
    ok(desk.gateway.packageFigures.length === 6, `发布台一次发布 6 条展签配图（实测 ${desk.gateway.packageFigures.length}）`);
    ok(desk.gateway.catalog.length === 3, '访客公开目录只有 3 个 public 素材编号');
    await browser.close();
  }

  const browser = await chromium.launch({ headless: true });

  // ---------- 第一轮：冷开，单图即走 ----------
  console.log('\n== 第一轮：冷开单图即走（L1 / MAT-001）==');
  {
    const cold = await coldContext(browser);
    const t0 = Date.now();
    await cold.page.goto(`${BASE}viewer/?label=L1`);
    await waitCurrent(cold.page, { status: 'ready', materialId: 'MAT-001' });
    await waitPainted(cold.page, 'MAT-001'); // 等 canvas onPainted 埋点落账，再读出图时刻
    const vs = await cold.page.evaluate(() => window.__viewerState());
    await cold.page.waitForTimeout(300); // 等待响应 body 回填 sha/字节
    const wallMs = Date.now() - t0;
    const firstPaint = vs.paints[0]?.paintMs ?? null;
    const receiptBytes = cold.imageResponses.reduce((s, r) => s + r.bytes, 0);
    console.log(`  首次正确出图：埋点 ${firstPaint?.toFixed(1)}ms，墙钟 ${wallMs}ms；首幅实收 ${receiptBytes}B`);
    ok(firstPaint !== null && firstPaint <= LIMITS.firstMs, `首次正确缩略图在 1000ms 内出图（实测 ${firstPaint?.toFixed(1)}ms）`);
    ok(cold.thumbRequests.length === 1, `第一轮只发起 1 次公开图片请求（实测 ${cold.thumbRequests.length}）`);
    ok(
      cold.imageResponses[0]?.sha256 === manifest.materials['MAT-001'].thumb.sha256,
      '第一张图字节 sha256 等于 MAT-001 批准缩略图真值（非同义的馆内原图）',
    );
    ok(receiptBytes === manifest.materials['MAT-001'].thumb.bytes, `首幅实收量 ${receiptBytes}B 与素材真值一致`);
    ok(cold.forbiddenHits.length === 0, `第一轮访客窗口零馆内/未定请求（异常 ${cold.forbiddenHits.join(',') || '无'}）`);
    report.rounds.push({ round: 1, mode: 'single', firstPaintMs: firstPaint, wallMs, imageBytes: receiptBytes, responses: cold.imageResponses.length });
    await cold.context.close();
  }

  // ---------- 第二轮：冷开连看三个不同批准图号 + 回看 ----------
  console.log('\n== 第二轮：冷开连看 L1→L2→L3，再回看 L1 ==');
  let round2;
  {
    const cold = await coldContext(browser);
    const t0 = Date.now();
    await cold.page.goto(`${BASE}viewer/?label=L1`);
    await waitCurrent(cold.page, { status: 'ready', materialId: 'MAT-001' });
    await waitPainted(cold.page, 'MAT-001');
    const v1 = await cold.page.evaluate(() => window.__viewerState());
    const firstPaint = v1.paints[0]?.paintMs ?? null;
    const switchWaits = [];

    for (const [label, mat] of [['L2', 'MAT-002'], ['L3', 'MAT-003']]) {
      const ts = Date.now();
      await cold.page.selectOption('.viewer nav select', label);
      await waitCurrent(cold.page, { status: 'ready', materialId: mat });
      await waitPainted(cold.page, mat); // 等本素材本次 onPainted 落账再读 switchMs
      const v = await cold.page.evaluate(() => window.__viewerState());
      const wall = Date.now() - ts;
      const last = v.paints.filter((p) => p.materialId === mat).at(-1);
      switchWaits.push({ label, material: mat, switchMs: last?.switchMs ?? null, wallMs: wall });
    }

    // 回看 L1：必须命中内存缓存，零新请求、零重传（以同步 request 计数与应用 receipts 为准）
    const requestsBeforeRevisit = cold.thumbRequests.length;
    const receiptsBeforeRevisit = (await cold.page.evaluate(() => window.__viewerState().receipts)).length;
    await cold.page.selectOption('.viewer nav select', 'L1');
    const revisit = await waitCurrent(cold.page, { materialId: 'MAT-001', fromCache: true });
    const revisitPaint = revisit.paints.filter((p) => p.labelId === 'L1').at(-1);
    await cold.page.waitForTimeout(300);
    const requestsAfterRevisit = cold.thumbRequests.length;
    const receiptsAfterRevisit = await cold.page.evaluate(() => window.__viewerState().receipts.length);
    const retransmit = receiptsAfterRevisit - receiptsBeforeRevisit; // 应用侧网络接收流水增量

    const totalBytes = cold.imageResponses.reduce((s, r) => s + r.bytes, 0);
    const roundWall = Date.now() - t0;
    console.log(`  首图 ${firstPaint?.toFixed(1)}ms；切换等待 ${switchWaits.map((w) => `${w.label}=${w.switchMs?.toFixed(1)}ms`).join('，')}`);
    console.log(`  回看 switchMs=${revisitPaint?.switchMs?.toFixed(1)}ms，回看新增请求 ${requestsAfterRevisit - requestsBeforeRevisit}、新增接收 ${retransmit} 笔；本轮公开图片合计 ${totalBytes}B（上限 450KiB=${LIMITS.roundBytes}B）`);

    ok(firstPaint !== null && firstPaint <= LIMITS.firstMs, `第二轮首幅出图 ≤1000ms（实测 ${firstPaint?.toFixed(1)}ms）`);
    for (const w of switchWaits) {
      ok(w.switchMs !== null && w.switchMs <= LIMITS.laterMs, `${w.label} 后续正确出图 ≤650ms（实测 ${w.switchMs?.toFixed(1)}ms）`);
    }
    ok(cold.thumbRequests.length === 3, `连看三张不同批准图只发起 3 次缩略图请求（实测 ${cold.thumbRequests.length}）`);
    ok(requestsAfterRevisit === requestsBeforeRevisit, '回看第一幅未发起任何新的图片网络请求（内存缓存命中）');
    ok(retransmit === 0, `回看零重传（应用实收流水增量 ${retransmit}，应为 0）`);
    ok(receiptsAfterRevisit === 3, `应用侧网络接收流水仍为 3 笔（实测 ${receiptsAfterRevisit}）`);
    ok(totalBytes <= LIMITS.roundBytes, `本轮公开图片合计 ${totalBytes}B ≤ 450KiB（${LIMITS.roundBytes}B）`);
    ok(cold.forbiddenHits.length === 0, `第二轮访客窗口零馆内/未定请求（异常 ${cold.forbiddenHits.join(',') || '无'}）`);

    // 实收 sha 与三张批准缩略图真值逐一对应（待所有响应 body 回填后读取）
    await cold.page.waitForTimeout(300);
    const got = Object.fromEntries(cold.imageResponses.map((r) => [r.sha256, r.bytes]));
    for (const mat of ['MAT-001', 'MAT-002', 'MAT-003']) {
      const truth = manifest.materials[mat].thumb;
      ok(got[truth.sha256] === truth.bytes, `${mat} 实收字节 sha256/字节与批准缩略图真值一致`);
    }
    round2 = cold;
    report.rounds.push({
      round: 2,
      mode: 'batch',
      firstPaintMs: firstPaint,
      roundWallMs: roundWall,
      switchWaits,
      revisitSwitchMs: revisitPaint?.switchMs ?? null,
      retransmitBytes: retransmit,
      imageBytes: totalBytes,
      responses: cold.imageResponses.length,
    });
  }

  // ---------- 真实像素核对（三张批准图 + 占位图） ----------
  console.log('\n== 真实像素与图注核对 ==');
  {
    const page = round2.page;
    for (const [label, mat] of [['L1', 'MAT-001'], ['L2', 'MAT-002'], ['L3', 'MAT-003']]) {
      await page.selectOption('.viewer nav select', label);
      await waitCurrent(page, { status: 'ready', materialId: mat });
      await waitPainted(page, mat);
      const truth = manifest.materials[mat].thumb.samples;
      const actual = await canvasSamples(page, truth.map((s) => ({ name: s.name, x: s.x, y: s.y })));
      ok(sameSamples(actual, truth), `${label}/${mat} canvas 真实像素与 manifest 真值逐点一致`);
      report.pixels.push({ label, material: mat, actual, expected: truth });
    }

    // 同图不同展签：L6 与 L1 共用 MAT-001，但图注/替代文字各自独立
    const text = await page.evaluate(() => {
      const root = document.querySelector('.viewer-stage');
      return { alt: root.querySelector('.figure-alt')?.textContent, caption: root.querySelector('.figure-caption')?.textContent };
    });
    await page.selectOption('.viewer nav select', 'L1');
    await waitCurrent(page, { materialId: 'MAT-001' });
    const l1text = await page.evaluate(() => ({
      alt: document.querySelector('.viewer-stage .figure-alt').textContent,
      caption: document.querySelector('.viewer-stage .figure-caption').textContent,
    }));
    await page.selectOption('.viewer nav select', 'L6');
    await waitCurrent(page, { materialId: 'MAT-001' });
    const l6text = await page.evaluate(() => ({
      alt: document.querySelector('.viewer-stage .figure-alt').textContent,
      caption: document.querySelector('.viewer-stage .figure-caption').textContent,
    }));
    ok(l1text.alt !== l6text.alt && l1text.caption !== l6text.caption, 'L1 与 L6 引用同一 MAT-001 但各自使用自己的替代文字与图注');
    ok(l6text.caption === DEFAULT_FIGURES[5].caption && l6text.alt === DEFAULT_FIGURES[5].alt, 'L6 图注/替代文字字面值与申报完全一致');
    ok(l1text.caption === DEFAULT_FIGURES[0].caption, 'L1 图注字面值与申报完全一致');
    report.captions.push({ l1: l1text, l6: l6text });

    // 公开画面不存在任何可输入控件，文字不会变成控件
    const controlCount = await page.evaluate(() => document.querySelectorAll('.viewer-stage input,.viewer-stage select,.viewer-stage textarea,.viewer-stage button').length);
    ok(controlCount === 0, `公开画面控件数为 0（实测 ${controlCount}），替代文字只以文本存在`);

    // 无权/未定：L4(staff-only)、L5(undetermined) 落占位，像素等于占位真值，文字保留
    for (const label of ['L4', 'L5']) {
      await page.selectOption('.viewer nav select', label);
      const v = await waitCurrent(page, { placeholder: true });
      const actual = await canvasSamples(page, manifest.placeholder.samples.map((s) => ({ name: s.name, x: s.x, y: s.y })));
      ok(sameSamples(actual, manifest.placeholder.samples), `${label} 公开画面为占位图且像素等于占位真值`);
      const cap = await page.evaluate(() => document.querySelector('.viewer-stage .figure-caption').textContent);
      ok(cap.length > 0, `${label} 落占位后旧展签图注文字仍可看`);
      ok(v.current.bytes === 0, `${label} 不产生公开图片字节`);
    }
  }

  // ---------- 服务端权利门控：同名原图/馆内/未定零外泄 ----------
  console.log('\n== 权利门控：馆内/未定/同名原图对访客零字节 ==');
  {
    const anon = await fetch(new URL('api/thumbs/MAT-004.png', BASE));
    ok(anon.status === 404, `仅馆内素材 MAT-004 的公开缩略图请求 → 404（实测 ${anon.status}）`);
    const und = await fetch(new URL('api/thumbs/MAT-005.png', BASE));
    ok(und.status === 404, `来源未定 MAT-005 的公开缩略图请求 → 404（实测 ${und.status}）`);
    for (const name of ['image-0', 'image-3', 'image-4']) {
      const r = await fetch(new URL(`api/staff/masters/${name}.png`, BASE));
      ok(r.status === 401, `匿名取馆内原图 ${name}.png → 401（实测 ${r.status}）`);
    }
    // 同名原图与公开缩略图必须是不同字节
    const m1 = manifest.materials['MAT-001'];
    ok(m1.master.sha256 !== m1.thumb.sha256 && m1.master.bytes > m1.thumb.bytes, 'MAT-001 同名馆内原图与公开缩略图字节/sha 不同，访客拿到的只能是缩略图');
    report.rights = { anonymousThumb404: ['MAT-004', 'MAT-005'], anonymousMaster401: ['image-0', 'image-3', 'image-4'] };
  }

  // ---------- 撤回：旧页换占位、文字保留、新会话 410 ----------
  console.log('\n== 撤回 MAT-001 全链路 ==');
  {
    const page = round2.page;
    await page.selectOption('.viewer nav select', 'L1');
    await waitCurrent(page, { status: 'ready', materialId: 'MAT-001' });
    const captionBefore = await page.evaluate(() => document.querySelector('.viewer-stage .figure-caption').textContent);

    await staffApi('api/desk/revoke', { materialId: 'MAT-001' });
    const swapped = await page.waitForFunction(() => {
      const s = window.__viewerState();
      return s.revoked.includes('MAT-001') && s.current?.placeholder === true;
    }, { timeout: 5000 });
    void swapped;
    const vsAfter = await page.evaluate(() => window.__viewerState());
    ok(vsAfter.revokeSwapMs !== null && vsAfter.revokeSwapMs <= LIMITS.revokeSwapMs, `撤回后 ${vsAfter.revokeSwapMs?.toFixed(1)}ms 内换成占位（限 500ms）`);
    const phPixels = await canvasSamples(page, manifest.placeholder.samples.map((s) => ({ name: s.name, x: s.x, y: s.y })));
    ok(sameSamples(phPixels, manifest.placeholder.samples), '撤回后画面像素为占位图真值');
    const captionAfter = await page.evaluate(() => document.querySelector('.viewer-stage .figure-caption').textContent);
    ok(captionBefore === captionAfter && captionAfter.length > 0, '撤回后旧展签图注文字继续可看且字面值不变');

    // 旧页面重复进入（reload）
    await page.reload();
    const reEnter = await waitCurrent(page, { placeholder: true });
    ok(reEnter.current.materialId === null && reEnter.current.placeholder, '旧页面重新进入后撤回素材呈现占位');
    const rePixels = await canvasSamples(page, manifest.placeholder.samples.map((s) => ({ name: s.name, x: s.x, y: s.y })));
    ok(sameSamples(rePixels, manifest.placeholder.samples), '旧页面重入占位像素正确');

    // 新会话打开：占位 + 撤回之后新发起的请求无法取得素材（410）
    const fresh = await coldContext(browser);
    await fresh.page.goto(`${BASE}viewer/?label=L1`);
    await waitCurrent(fresh.page, { placeholder: true });
    const freshPixels = await canvasSamples(fresh.page, manifest.placeholder.samples.map((s) => ({ name: s.name, x: s.x, y: s.y })));
    ok(sameSamples(freshPixels, manifest.placeholder.samples), '新会话打开旧展签同样为占位');
    const probe = await fresh.page.evaluate(async () => {
      const r = await fetch('/api/thumbs/MAT-001.png', { cache: 'no-store' });
      return r.status;
    });
    await fresh.page.waitForTimeout(300);
    const freshApp = await fresh.page.evaluate(() => window.__viewerState());
    ok(probe === 410, `撤回之后新会话发起的请求返回 410（实测 ${probe}），取不到已撤回素材`);
    ok(
      fresh.imageResponses.length === 0 && freshApp.receipts.length === 0 && freshApp.sessionTotalBytes === 0,
      `新会话没有任何已撤回素材的成功图片字节（成功响应 ${fresh.imageResponses.length}，应用实收 ${freshApp.sessionTotalBytes}B）`,
    );
    ok(fresh.forbiddenHits.length === 0, '新会话仍零馆内/未定素材请求');
    report.revocation = {
      swapMs: vsAfter.revokeSwapMs,
      captionRetained: captionAfter,
      newSessionStatus: probe,
      reEnterPlaceholder: true,
    };
    await fresh.context.close();
  }

  await browser.close();

  // ---------- 访客 bundle 静态审计：不含馆内素材与馆员接口 ----------
  console.log('\n== 访客 bundle 隔离审计 ==');
  {
    const viewerHtml = await readFile(resolve(ROOT, 'dist/viewer/index.html'), 'utf8');
    const chunks = [...viewerHtml.matchAll(/assets\/[\w.-]+\.js/g)].map((m) => m[0]);
    const leaks = [];
    for (const chunk of chunks) {
      const code = await readFile(resolve(ROOT, 'dist', chunk), 'utf8');
      for (const pat of ['staff/masters', 'staff/thumbs', 'MAT-004', 'MAT-005', 'staff-token', 'X-Staff-Token', 'desk/publish', 'desk/revoke', 'desk/reset', 'image-3.png', 'image-4.png']) {
        if (code.includes(pat)) leaks.push({ chunk, pat });
      }
    }
    ok(leaks.length === 0, `访客入口加载的 chunk 不含馆内素材/馆员接口（异常 ${JSON.stringify(leaks)}）`);
    report.bundleAudit = { viewerChunks: chunks, leaks };
  }
} finally {
  try {
    process.kill(-gateway.pid, 'SIGTERM');
  } catch {
    /* 已退出 */
  }
  await rm(resolve(ROOT, 'server/data-verify'), { recursive: true, force: true }).catch(() => undefined);
}

await mkdir(resolve(ROOT, 'test-results'), { recursive: true });
await writeFile(resolve(ROOT, 'test-results/verify-figures-report.json'), JSON.stringify(report, null, 2), 'utf8');
console.log(`\n结论：${report.pass ? '全部通过 ✅' : '存在失败项 ❌'}`);
if (!report.pass) process.exit(1);
