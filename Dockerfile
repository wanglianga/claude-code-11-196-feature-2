# 第一阶段：安装依赖、生成受控素材并构建静态前端（发布台 + 访客窗口）
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --registry=https://registry.npmmirror.com || npm install --registry=https://registry.npmmirror.com
COPY . .
# 由单一事实源 materials.config.json 确定性生成缩略图/馆内原图/占位图/manifest
RUN node scripts/generate-assets.mjs && npm run build

# 第二阶段：单 Node 运行时。受控配图网关同时负责静态托管与逐请求权利校验，
# 不再需要独立 nginx；撤回表与发布包持久化到 /data 卷。
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data
COPY package.json ./
COPY --from=build /app/dist ./dist
COPY --from=build /app/server ./server
RUN mkdir -p /data && chown -R node:node /data /app
USER node
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/gateway.mjs"]
