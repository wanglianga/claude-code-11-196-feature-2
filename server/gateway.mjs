/**
 * 受控配图网关（零依赖，仅 node:http / node:fs / node:crypto）。
 *
 * 职责：
 *  1. 静态托管构建产物 dist/（发布台 / 与访客窗口 /viewer/）；
 *  2. 所有图片字节只经 API 下发，按“权利 + 当前修订发布包 + 撤回表”逐请求校验：
 *     - GET /api/thumbs/:id   仅当素材 rights=public、被当前发布包引用且未撤回时放行，
 *       一律 Cache-Control: no-store，撤回后旧页面/新会话的新请求都拿不到字节（410）；
 *     - GET /api/staff/*      必须携带馆员令牌，馆内原图与未定原图永不对匿名访客开放；
 *  3. 发布包与撤回表持久化到 data/desk-state.json，进程重启、浏览器新会话均不丢失；
 *  4. 公开出口 /api/state 只暴露公开目录（编号+名称）、发布包与撤回编号，
 *     不含任何 staff-only / undetermined 素材的文件名、像素或字节信息。
 */
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, extname, join, normalize, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST_DIR = process.env.DIST_DIR ? resolve(process.env.DIST_DIR) : resolve(ROOT, 'dist');
const ASSETS_DIR = resolve(ROOT, 'server/assets');
const DATA_DIR = process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : resolve(ROOT, 'server/data');
const STATE_PATH = join(DATA_DIR, 'desk-state.json');
const MANIFEST_PATH = resolve(ROOT, 'server/materials.manifest.json');
const PORT = Number(process.env.PORT || 8080);
/** 演示环境固定馆员令牌；生产应换用密钥管理 */
const STAFF_TOKEN = process.env.STAFF_TOKEN || 'staff-token-demo-2026';
const MATERIAL_ID_RE = /^MAT-\d{3}$/;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

const manifest = JSON.parse(await readFile(MANIFEST_PATH, 'utf8'));
const MATERIALS = manifest.materials;

/**
 * 服务端权利状态：发布包 + 撤回表，落盘持久化。
 * @typedef {{labelId:string, revisionId:string, materialId:string,
 *   crop:{x:number,y:number,width:number,height:number}|null, alt:string, caption:string}} PublishedFigure
 * @typedef {{publishedAt:string, figures:PublishedFigure[]}} PublishedPackage
 * @typedef {{revision:number, publishedAt:string|null, package:PublishedPackage|null, revoked:string[]}} DeskState
 */

const EMPTY_STATE = { revision: 0, publishedAt: null, package: null, revoked: [] };

async function loadState() {
  try {
    const raw = await readFile(STATE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      revision: Number(parsed.revision) || 0,
      publishedAt: parsed.publishedAt ?? null,
      package: parsed.package ?? null,
      revoked: Array.isArray(parsed.revoked) ? parsed.revoked : [],
    };
  } catch {
    return { ...EMPTY_STATE };
  }
}

let state = await loadState();

async function persistState() {
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(STATE_PATH, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

function sendJson(res, status, body) {
  const buf = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': buf.length,
  });
  res.end(buf);
}

function sendPng(res, status, buf, extra = {}) {
  res.writeHead(status, {
    'content-type': 'image/png',
    'content-length': buf.length,
    ...extra,
  });
  res.end(buf);
}

function isStaff(req) {
  const header = req.headers['x-staff-token'];
  const token = Array.isArray(header) ? header[0] : header;
  return token === STAFF_TOKEN;
}

function readBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        rejectBody(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolveBody({});
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        rejectBody(err);
      }
    });
    req.on('error', rejectBody);
  });
}

/** 公开出口：剔除一切馆内/未定素材细节，只给访客该看到的目录与发布包 */
function publicStateView() {
  const catalog = Object.values(MATERIALS)
    .filter((m) => m.rights === 'public')
    .map((m) => ({ id: m.id, title: m.title }));
  return {
    revision: state.revision,
    publishedAt: state.publishedAt,
    revoked: [...state.revoked],
    catalog,
    package: state.package,
  };
}

function isReferencedByPackage(materialId) {
  return Boolean(state.package && state.package.figures.some((f) => f.materialId === materialId));
}

async function statOrNull(p) {
  try {
    return await stat(p);
  } catch {
    return null;
  }
}

async function serveStatic(req, res, pathname) {
  const rel = decodeURIComponent(pathname);
  // 规范化后必须仍位于 DIST_DIR 内，杜绝目录穿越
  const filePath = normalize(join(DIST_DIR, rel));
  const inside = relative(DIST_DIR, filePath);
  if (inside.startsWith('..') || relative(DIST_DIR, filePath) === '') {
    if (rel !== '/') {
      sendJson(res, 403, { error: 'forbidden' });
      return true;
    }
  }
  if (existsSync(filePath) && (await statOrNull(filePath))?.isFile()) {
    const buf = await readFile(filePath);
    const type = MIME[extname(filePath).toLowerCase()] || 'application/octet-stream';
    const cacheControl = extname(filePath) === '.html' ? 'no-store' : 'public, max-age=3600';
    res.writeHead(200, { 'content-type': type, 'cache-control': cacheControl, 'content-length': buf.length });
    res.end(buf);
    return true;
  }
  // 仅对“无扩展名的导航路径”做 SPA 回退；带扩展名的资源缺失一律真 404，
  // 避免把 index.html 冒充成 js/css/json 等资源。
  const ext = extname(rel);
  if (ext === '' || ext === '.html') {
    const fallback = rel.startsWith('/viewer') ? '/viewer/index.html' : '/index.html';
    const fbPath = join(DIST_DIR, fallback);
    if (existsSync(fbPath)) {
      const buf = await readFile(fbPath);
      res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
      res.end(buf);
      return true;
    }
  }
  return false;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  try {
    if (req.method === 'GET' && pathname === '/healthz') {
      sendJson(res, 200, { ok: true, revision: state.revision });
      return;
    }

    // ---------- 公开状态出口（访客窗口使用，不含馆内素材信息） ----------
    if (req.method === 'GET' && pathname === '/api/state') {
      sendJson(res, 200, publicStateView());
      return;
    }

    // ---------- 馆员侧完整目录（含权利/原图/像素真值） ----------
    if (req.method === 'GET' && pathname === '/api/materials') {
      if (!isStaff(req)) {
        sendJson(res, 401, { error: 'unauthorized', reason: '需要馆员令牌' });
        return;
      }
      sendJson(res, 200, {
        manifest,
        revoked: [...state.revoked],
        package: state.package,
        revision: state.revision,
      });
      return;
    }

    // ---------- 占位图：无权/撤回/缺申报时使用，不含任何敏感信息 ----------
    if (req.method === 'GET' && pathname === '/api/placeholder.png') {
      const buf = await readFile(join(ASSETS_DIR, 'placeholder.png'));
      sendPng(res, 200, buf, { 'cache-control': 'public, max-age=300' });
      return;
    }

    // ---------- 公开缩略图：逐请求权利校验，no-store，撤回即 410 ----------
    let match = pathname.match(/^\/api\/thumbs\/(MAT-\d{3})\.png$/);
    if (req.method === 'GET' && match) {
      const id = match[1];
      const material = MATERIALS[id];
      if (state.revoked.includes(id)) {
        sendJson(res, 410, { error: 'revoked', materialId: id, reason: '素材已撤回，不再对外提供' });
        return;
      }
      if (!material || material.rights !== 'public' || !material.thumb) {
        // 馆内/未定/不存在统一 404，不泄露素材是否存在
        sendJson(res, 404, { error: 'not-found', reason: '无公开缩略图' });
        return;
      }
      if (!isReferencedByPackage(id)) {
        sendJson(res, 409, { error: 'not-published', materialId: id, reason: '未被当前修订发布包引用' });
        return;
      }
      const buf = await readFile(join(ASSETS_DIR, 'thumbs', material.thumb.fileName));
      sendPng(res, 200, buf, {
        'cache-control': 'no-store',
        'x-material-id': id,
        'x-content-sha256': material.thumb.sha256,
      });
      return;
    }

    // ---------- 馆员侧原图：必须令牌，且文件白名单化 ----------
    match = pathname.match(/^\/api\/staff\/masters\/(image-\d+)\.png$/);
    if (req.method === 'GET' && match) {
      if (!isStaff(req)) {
        sendJson(res, 401, { error: 'unauthorized', reason: '馆内原图仅馆员可取' });
        return;
      }
      const fileName = `${match[1]}.png`;
      const allowed = Object.values(MATERIALS)
        .map((m) => m.master.fileName)
        .includes(fileName);
      if (!allowed) {
        sendJson(res, 404, { error: 'not-found' });
        return;
      }
      const buf = await readFile(join(ASSETS_DIR, 'masters', fileName));
      sendPng(res, 200, buf, { 'cache-control': 'no-store' });
      return;
    }

    // ---------- 馆员侧缩略图（含已撤回，供后台核对状态） ----------
    match = pathname.match(/^\/api\/staff\/thumbs\/(MAT-\d{3})\.png$/);
    if (req.method === 'GET' && match) {
      if (!isStaff(req)) {
        sendJson(res, 401, { error: 'unauthorized' });
        return;
      }
      const material = MATERIALS[match[1]];
      if (!material || !material.thumb) {
        sendJson(res, 404, { error: 'not-found' });
        return;
      }
      const buf = await readFile(join(ASSETS_DIR, 'thumbs', material.thumb.fileName));
      sendPng(res, 200, buf, { 'cache-control': 'no-store' });
      return;
    }

    // ---------- 馆员写操作：发布 / 撤回 / 重置 ----------
    if (req.method === 'POST' && pathname === '/api/desk/publish') {
      if (!isStaff(req)) {
        sendJson(res, 401, { error: 'unauthorized' });
        return;
      }
      const body = await readBody(req);
      if (!body || !Array.isArray(body.figures)) {
        sendJson(res, 400, { error: 'bad-request', reason: 'figures 必须为数组' });
        return;
      }
      const figures = [];
      for (const f of body.figures) {
        const materialId = String(f.materialId || '');
        // 空编号=申请值缺失，允许进发布包（公开侧落占位）；非空编号必须已登记。
        // 馆内/未定素材也允许保留在展签文字记录里，但字节出口 /api/thumbs 会拦截，
        // 因此它们只能以占位图进入公开画面，绝无真实字节外泄。
        if (materialId && !MATERIAL_ID_RE.test(materialId)) {
          sendJson(res, 400, { error: 'bad-request', reason: '素材编号非法' });
          return;
        }
        if (materialId && !MATERIALS[materialId]) {
          sendJson(res, 404, { error: 'unknown-material', materialId, reason: '素材编号不在受控目录' });
          return;
        }
        figures.push({
          labelId: String(f.labelId || ''),
          revisionId: String(f.revisionId || ''),
          materialId,
          crop: f.crop ?? null,
          alt: String(f.alt ?? ''),
          caption: String(f.caption ?? ''),
        });
      }
      const publishedAt = new Date().toISOString();
      state = {
        ...state,
        revision: state.revision + 1,
        publishedAt,
        package: { publishedAt, figures },
      };
      await persistState();
      sendJson(res, 200, { ok: true, revision: state.revision, package: state.package });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/desk/revoke') {
      if (!isStaff(req)) {
        sendJson(res, 401, { error: 'unauthorized' });
        return;
      }
      const body = await readBody(req);
      if (!body || !MATERIAL_ID_RE.test(body.materialId || '')) {
        sendJson(res, 400, { error: 'bad-request', reason: '素材编号非法' });
        return;
      }
      if (!state.revoked.includes(body.materialId)) {
        state = { ...state, revoked: [...state.revoked, body.materialId] };
        await persistState();
      }
      sendJson(res, 200, { ok: true, revoked: state.revoked });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/desk/reset') {
      if (!isStaff(req)) {
        sendJson(res, 401, { error: 'unauthorized' });
        return;
      }
      state = { ...EMPTY_STATE };
      await persistState();
      sendJson(res, 200, { ok: true, state });
      return;
    }

    // ---------- 静态资源 ----------
    if (req.method === 'GET') {
      const handled = await serveStatic(req, res, pathname);
      if (handled) return;
    }

    sendJson(res, 404, { error: 'not-found', path: pathname });
  } catch (err) {
    sendJson(res, 500, { error: 'server-error', message: err instanceof Error ? err.message : String(err) });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`受控配图网关已启动：http://0.0.0.0:${PORT}（静态目录 ${DIST_DIR}）`);
  console.log(`权利状态：revision=${state.revision}，撤回=[${state.revoked.join(',') || '无'}]，发布包=${state.package ? state.package.figures.length : 0} 条展签配图`);
});

// 确保数据目录存在，避免首次写入失败
await mkdir(DATA_DIR, { recursive: true }).catch(() => undefined);
