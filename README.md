# 图书馆展签安全发布台 · 受控配图与图注

React 19 + TypeScript + Vite 的展签发布台，叠加一套**受控配图**能力：来稿只能按**素材编号**
申报图片，裁剪与替代文字、图注可编辑；公开网页（访客窗口）只显示馆方在**当前修订批准的缩略图**，
只有馆内权利的原图、来源未定的图不能进入公开画面，也不能进入公开窗口收到的任何资料。

交付包含两个同源入口和一个零依赖 Node 网关：

- 发布台 `/`：馆员申报配图、编辑裁剪/替代文字/图注、发布、撤回，并可凭令牌查看馆内原图；
- 访客公开窗口 `/viewer/`：独立 bundle，只含公开接口，呈现当前修订批准的缩略图与图注；
- 受控配图网关 `server/gateway.mjs`：零第三方依赖（仅 node:http/fs/zlib），同时负责
  静态托管与**逐请求权利校验**，发布包与撤回表落盘持久化（撤回跨会话、跨重启生效）。

## 受控配图安全模型

1. **编号申报，不含文件名/URL**：来稿只填写受控目录里的素材编号（`MAT-001…`），
   无法夹带任意地址；申请值缺失（空编号）时公开侧给占位图，不发任何图片请求。
2. **缩略图与同名原图物理隔离**：每个素材的公开缩略图在 `server/assets/thumbs/`，
   馆内/未定原图在 `server/assets/masters/`，两者可共用同一“短名”语义但字节与像素完全不同；
   网关只可能把 `thumbs/` 经公开接口下发，原图接口必须带馆员令牌。
3. **逐请求门控 + no-store**：`GET /api/thumbs/:id` 仅当素材 `rights=public`、被当前发布包引用
   且未撤回时放行，并带 `Cache-Control: no-store`；撤回后旧页面与**新会话新发起的请求都拿不到字节**
   （返回 410）。馆内/未定素材的公开请求统一 404，不泄露素材是否存在。
4. **访客 bundle 物理隔离**：`/viewer/` 的依赖闭包只引用公开 API 模块，馆员接口路径、令牌、
   staff-only/undetermined 素材编号与原图文件名都不会出现在访客加载的任何 chunk 里（验收脚本静态扫描）。
5. **替代文字保留字面值**：alt/图注一律以 React 文本子节点渲染（自动转义），公开画面无任何
   input/select/textarea/button，文字不会变成控件；多个展签引用同一图片时各自保存并显示自己的说明。
6. **撤回可回看、占位快速切换**：撤回后旧展签的图注文字继续可看，图片在 500 ms 内换成预取的占位图；
   占位图启动即预取，切换不等待网络。
7. **回看零重传**：已下载的缩略图保存在内存缓存，回看同一素材命中缓存、零新请求、零字节。

素材由 `scripts/generate-assets.mjs` 从单一事实源 `server/materials.config.json` 确定性生成
（手写 PNG 编码 + node:zlib），每张图带唯一纯色标记块，`server/materials.manifest.json`
记录 sha256、字节、尺寸与采样点真实 RGB，供网关与验收逐像素核对。

## 本地启动

要求 Node 22（仓库在 Node 22.14 / npm 10.9 下验证）。

```bash
npm ci                 # 安装依赖
npm run assets         # 由 materials.config.json 生成图片与 manifest（仓库已附带，可重复执行）
npm run build          # 类型检查 + 多页构建到 dist/（发布台与 /viewer/）
npm start              # 启动网关（默认 http://127.0.0.1:8080），同时托管 dist/ 与 /api
```

打开：

- 发布台：http://127.0.0.1:8080/
- 访客公开窗口：http://127.0.0.1:8080/viewer/

本地开发（热更新）：一个终端 `npm start` 跑网关（8080），另一个终端 `npm run dev` 跑 Vite（5173），
Vite 已配置把 `/api` 代理到 `http://127.0.0.1:8080`（可用环境变量 `GATEWAY_ORIGIN` 覆盖）。

### Docker 一键启动

```bash
docker compose up --build
# 发布台  http://localhost:8080/
# 访客窗口 http://localhost:8080/viewer/
```

多阶段 `Dockerfile`：Node 构建（生成素材 + 多页构建）→ 单 Node 运行时跑网关；
权利状态（发布包/撤回表）写入命名卷 `desk-data`（容器内 `/data`），重建不丢失。

### 测试账号 / 令牌

- 访客窗口与所有公开接口：**无需账号**，匿名访问，且拿不到任何馆内/未定素材。
- 馆员操作（查看馆内原图、发布、撤回、重置）：需要馆员令牌，演示环境固定为
  **`staff-token-demo-2026`**（可由环境变量 `STAFF_TOKEN` 覆盖）。在发布台顶部
  “馆员令牌”输入框填入并保存即可；令牌仅保存在浏览器 localStorage，随 `X-Staff-Token` 头发送。
- 网关运行时数据目录可用 `DATA_DIR` 覆盖（默认 `server/data/`），端口用 `PORT` 覆盖（默认 8080）。

## 操作流程

1. 发布台顶部填入馆员令牌并保存，“受控配图与图注”面板出现馆内原图与权利状态。
2. 每个展签从下拉**选择素材编号**（含可公开/仅馆内/来源未定/未申报），编辑裁剪百分比、
   替代文字与图注；L1 与 L6 默认引用同一 `MAT-001` 但说明各自独立。
3. 点“发布全部展签配图”，网关生成新修订发布包；右侧“公开预览”与访客窗口同门控。
4. 选中某展签点“撤回当前素材”，撤回表落盘；公开侧立即换占位、文字保留。
5. 点“重置权利状态”清空网关发布包/撤回表与本地草稿，回到初始基线。

## 验证方式与实际结论

先 `npm run build`，再运行（脚本自行启停网关，使用 Playwright 驱动 860×680 Chromium）：

```bash
npm run verify:figures   # 本题受控配图验收
npm run verify           # 原有展签过筛/收紧验收（无回归）
```

`scripts/verify-figures.mjs` 用 CDP 精确模拟**下行 700 KiB/s、往返 100 ms**，并完成两轮冷开：

- 第一轮（单图即走）：冷开只打开一张批准图的展签后退出；
- 第二轮（连看不同图）：冷开连续打开引用三个不同批准图号的展签，再回看第一幅；
- 逐点核对 canvas 真实像素与 manifest 真值、图注/替代文字字面值、同图不同展签各自说明；
- 核对同名馆内原图、仅馆内/未定素材对访客零字节；撤回后旧页重入与新会话均为占位，
  且撤回之后新发起的请求返回 410；静态扫描访客 bundle 无任何馆员接口/馆内素材信息。

最近一次实跑结论（机器相关，数值会波动；报告落盘 `test-results/verify-figures-report.json`）：

| 验证项 | 时限/预期 | 实测 | 结果 |
| --- | --- | --- | --- |
| 第一轮首次正确缩略图出图 | ≤ 1000 ms | 约 808 ms | 通过 |
| 第一轮首幅实收量 | 仅 1 张、35598 B | 1 请求 / 35598 B，sha 与真值一致 | 通过 |
| 第二轮首次正确出图 | ≤ 1000 ms | 约 793 ms | 通过 |
| 后续各次出图（L2、L3） | 每次 ≤ 650 ms | 约 157 ms / 155 ms | 通过 |
| 第二轮公开图片合计 | ≤ 450 KiB（460800 B） | 106757 B（3 张） | 通过 |
| 回看第一幅 | 零新请求、零重传 | 新增请求 0、重传 0 B，命中缓存约 0.5 ms | 通过 |
| 三张批准图真实像素 | 与 manifest 采样点逐点一致 | 全部一致 | 通过 |
| 图注/替代文字字面值 | 同图不同展签各自说明、字面保留 | L1≠L6 且与申报一致，公开画面控件数 0 | 通过 |
| 馆内/未定/同名原图外泄 | 对访客零字节 | 公开请求 404、原图匿名 401，访客零相关请求 | 通过 |
| 撤回换占位 | ≤ 500 ms | 约 0.2–2 ms，占位像素正确、图注保留 | 通过 |
| 撤回后旧页重入 / 新会话 | 均占位；新请求取不到素材 | 占位一致；新会话请求返回 410、成功字节 0 | 通过 |
| 访客 bundle 隔离 | 无馆员接口/馆内素材信息 | 静态扫描 0 命中 | 通过 |

两个脚本最终均输出 `结论：全部通过 ✅`（任一断言失败时进程以非零码退出）。

## 目录结构

```
server/
  materials.config.json     素材单一事实源（编号/权利/颜色/标记/裁剪）
  generate 在 scripts/      由 config 确定性生成 assets/ 与 manifest
  assets/thumbs/            公开缩略图（MAT-xxx.thumb.png，小字节）
  assets/masters/           馆内/未定原图（image-x.png，大字节，仅馆员可取）
  assets/placeholder.png    无权/撤回/缺申报占位图
  materials.manifest.json   sha256/字节/尺寸/采样像素真值
  gateway.mjs               零依赖网关：静态托管 + 权利校验 + 发布/撤回持久化
src/
  core/figureTypes.ts        共享类型与时限/预算常量
  core/figureApi.public.ts   公开 API（访客窗口依赖闭包仅此）
  core/figureApi.staff.ts    馆员 API（令牌/原图/发布/撤回，仅发布台引用）
  core/usePublicImage.ts     公开缩略图 fetch+blob、内存缓存、字节计量、归属键防错配
  core/useStaffMaster.ts     馆员原图带令牌获取
  data/figureDrafts.ts       六个展签的初始配图申报（批准/重复/馆内/未定/缺失各场景）
  figures/FigureDesk.tsx     发布台受控配图面板
  figures/FigureView.tsx     画布渲染（裁剪、字面值 alt/图注、出图回调）
  viewer/main.tsx            访客公开窗口独立入口
scripts/
  generate-assets.mjs        素材与 manifest 生成器
  verify-figures.mjs         本题 860×680 节流两轮验收
  verify.mjs                 原有展签过筛/收紧验收
Dockerfile / docker-compose.yml   单 Node 运行时一键容器化
```

样本中的素材均为程序生成的合成图，馆内备注与展签文字为虚构，仅用于演示受控发布效果。
