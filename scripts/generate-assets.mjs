/**
 * 受控配图素材生成器（零依赖，仅用 node:zlib / node:crypto / node:fs）。
 *
 * 单一事实源是 server/materials.config.json，本脚本据此生成：
 *  - server/assets/thumbs/<素材编号>.thumb.png  公开缩略图（小字节、含唯一像素标记）
 *  - server/assets/masters/<短名>.png           馆内/未定原图（大字节、像素与同名缩略图不同）
 *  - server/assets/placeholder.png              无权/撤回/缺申报时的占位图
 *  - server/assets/approved-set.png             三张批准缩略图的横向拼版（仅馆内参考，不公开）
 *  - server/materials.manifest.json              sha256/字节/尺寸/采样像素真值（供网关与验收核对）
 *
 * 关键设计：
 *  - 公开缩略图与馆内原图刻意使用同一“短名”语义（配置里的 master.fileName），
 *    但文件名物理分离到 thumbs/ 与 masters/ 两个目录，网关只可能把 thumbs/ 发给访客；
 *  - 每张图带唯一纯色标记块，manifest 记录标记中心与底色采样点的真实 RGB，
 *    验收时浏览器读到的像素必须与 manifest 完全一致；
 *  - 像素由确定性 PRNG 生成，重复构建产物字节一致（sha256 稳定）。
 */
import { deflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_PATH = resolve(ROOT, 'server/materials.config.json');
const ASSETS_DIR = resolve(ROOT, 'server/assets');
const MANIFEST_PATH = resolve(ROOT, 'server/materials.manifest.json');

/** 确定性 32 位 PRNG：同种子同序列，保证构建可复现 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

/** RGB 位图 -> 8-bit RGB PNG（filter 0，zlib deflate） */
function encodePng(width, height, rgb) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type 2 = RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function clampByte(v) {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function inMarker(x, y, marker) {
  return x >= marker.x && x < marker.x + marker.w && y >= marker.y && y < marker.y + marker.h;
}

/**
 * 按规格渲染一张 RGB 图。
 * spec: { width,height,base:[r,g,b], noiseChannel?:0|1|2|-1(all), noiseAmplitude, seed, marker? }
 */
function renderImage(spec) {
  const { width, height } = spec;
  const rgb = Buffer.alloc(width * height * 3);
  const rand = mulberry32(spec.seed);
  const channel = spec.noiseChannel ?? 1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3;
      const marked = spec.marker && inMarker(x, y, spec.marker);
      const base = marked ? spec.marker.color : spec.base;
      const delta = spec.noiseAmplitude === 0 ? 0 : (rand() - 0.5) * 2 * spec.noiseAmplitude;
      for (let c = 0; c < 3; c += 1) {
        const noisy = channel === -1 || channel === c ? base[c] + delta : base[c];
        rgb[i + c] = clampByte(noisy);
      }
    }
  }
  return rgb;
}

function samplePoints(width, height, marker) {
  const points = [{ name: 'marker-center', x: marker.x + Math.floor(marker.w / 2), y: marker.y + Math.floor(marker.h / 2) }];
  // 两个远离标记块的底色采样点
  const corners = [
    { name: 'corner-tl', x: 4, y: 4 },
    { name: 'corner-br', x: width - 5, y: height - 5 },
  ];
  for (const p of corners) {
    if (!inMarker(p.x, p.y, marker)) points.push(p);
  }
  return points;
}

function readSamples(rgb, width, points) {
  return points.map((p) => {
    const i = (p.y * width + p.x) * 3;
    return { name: p.name, x: p.x, y: p.y, r: rgb[i], g: rgb[i + 1], b: rgb[i + 2] };
  });
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

async function main() {
  const config = JSON.parse(await readFile(CONFIG_PATH, 'utf8'));
  await rm(ASSETS_DIR, { recursive: true, force: true });
  await mkdir(resolve(ASSETS_DIR, 'thumbs'), { recursive: true });
  await mkdir(resolve(ASSETS_DIR, 'masters'), { recursive: true });

  const manifest = {
    thumbSize: config.thumbSize,
    masterSize: config.masterSize,
    materials: {},
    placeholder: null,
  };
  const approvedTiles = [];

  for (const mat of config.materials) {
    const entry = { id: mat.id, title: mat.title, rights: mat.rights, thumb: null, master: null };

    // 馆内/未定原图（所有素材都有原图，但只有 public 素材的缩略图可公开）
    const mSpec = {
      width: config.masterSize.width,
      height: config.masterSize.height,
      base: mat.master.base,
      noiseChannel: -1,
      noiseAmplitude: mat.master.noiseAmplitude,
      seed: mat.master.seed,
      marker: mat.master.marker,
    };
    const masterRgb = renderImage(mSpec);
    const masterPng = encodePng(mSpec.width, mSpec.height, masterRgb);
    const masterPath = resolve(ASSETS_DIR, 'masters', mat.master.fileName);
    await writeFile(masterPath, masterPng);
    entry.master = {
      fileName: mat.master.fileName,
      bytes: masterPng.length,
      sha256: sha256(masterPng),
      width: mSpec.width,
      height: mSpec.height,
      samples: readSamples(masterRgb, mSpec.width, samplePoints(mSpec.width, mSpec.height, mat.master.marker)),
    };

    if (mat.rights === 'public') {
      const tSpec = {
        width: config.thumbSize.width,
        height: config.thumbSize.height,
        base: mat.thumb.base,
        noiseChannel: mat.thumb.noiseChannel,
        noiseAmplitude: mat.thumb.noiseAmplitude,
        seed: mat.thumb.seed,
        marker: mat.thumb.marker,
      };
      const thumbRgb = renderImage(tSpec);
      const thumbPng = encodePng(tSpec.width, tSpec.height, thumbRgb);
      const thumbFileName = `${mat.id}.thumb.png`;
      await writeFile(resolve(ASSETS_DIR, 'thumbs', thumbFileName), thumbPng);
      entry.thumb = {
        fileName: thumbFileName,
        bytes: thumbPng.length,
        sha256: sha256(thumbPng),
        width: tSpec.width,
        height: tSpec.height,
        samples: readSamples(thumbRgb, tSpec.width, samplePoints(tSpec.width, tSpec.height, mat.thumb.marker)),
      };
      approvedTiles.push({ rgb: thumbRgb, width: tSpec.width, height: tSpec.height });
    }
    manifest.materials[mat.id] = entry;
  }

  // 占位图：中性灰底 + 边框 + 中央斜纹方块，像素同样记录真值
  const ph = config.placeholder;
  const phSpec = {
    width: config.thumbSize.width,
    height: config.thumbSize.height,
    base: ph.base,
    noiseChannel: -1,
    noiseAmplitude: 0,
    seed: 1,
    marker: { x: 120, y: 43, w: 80, h: 80, color: ph.mark },
  };
  const phRgb = renderImage(phSpec);
  // 画一圈边框
  for (let y = 0; y < phSpec.height; y += 1) {
    for (let x = 0; x < phSpec.width; x += 1) {
      if (x < 6 || y < 6 || x >= phSpec.width - 6 || y >= phSpec.height - 6) {
        const i = (y * phSpec.width + x) * 3;
        phRgb[i] = ph.frame[0];
        phRgb[i + 1] = ph.frame[1];
        phRgb[i + 2] = ph.frame[2];
      }
    }
  }
  const phPng = encodePng(phSpec.width, phSpec.height, phRgb);
  await writeFile(resolve(ASSETS_DIR, 'placeholder.png'), phPng);
  manifest.placeholder = {
    fileName: 'placeholder.png',
    bytes: phPng.length,
    sha256: sha256(phPng),
    width: phSpec.width,
    height: phSpec.height,
    samples: readSamples(phRgb, phSpec.width, [
      { name: 'marker-center', x: 160, y: 83 },
      { name: 'frame-tl', x: 2, y: 2 },
      { name: 'base', x: 16, y: 16 },
    ]),
  };

  // 批准拼版 960×166（对齐 fixture 的 approved-set.png 尺寸，仅馆内参考）
  if (approvedTiles.length > 0) {
    const tileW = approvedTiles[0].width;
    const tileH = approvedTiles[0].height;
    const sprite = Buffer.alloc(tileW * approvedTiles.length * tileH * 3);
    approvedTiles.forEach((tile, idx) => {
      tile.rgb.copy(sprite, idx * tileW * tileH * 3);
    });
    const spritePng = encodePng(tileW * approvedTiles.length, tileH, sprite);
    await writeFile(resolve(ASSETS_DIR, 'approved-set.png'), spritePng);
    manifest.approvedSet = {
      fileName: 'approved-set.png',
      bytes: spritePng.length,
      sha256: sha256(spritePng),
      width: tileW * approvedTiles.length,
      height: tileH,
    };
  }

  await writeFile(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  const pub = Object.values(manifest.materials).filter((m) => m.rights === 'public');
  const thumbTotal = pub.reduce((sum, m) => sum + m.thumb.bytes, 0);
  console.log('素材生成完成：');
  for (const m of Object.values(manifest.materials)) {
    console.log(
      `  ${m.id} [${m.rights}] 缩略图=${m.thumb ? `${m.thumb.bytes}B` : '无（不可公开）'} 原图=${m.master.bytes}B(${m.master.fileName})`,
    );
  }
  console.log(`  占位图=${manifest.placeholder.bytes}B；三张公开缩略图合计=${thumbTotal}B（验收上限 450KiB=460800B）`);
  if (thumbTotal >= 460800) throw new Error('公开缩略图总量超过 450KiB 预算');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
