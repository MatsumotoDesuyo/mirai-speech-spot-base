# アプリのコンテナのイメージ (#60)。build の context はこのフォルダ (10_speech_spot_app/02_value_creation/src)。
# 使い方と、build の引数・起動の時の環境変数・health は CICD.md の「コンテナのイメージ」。
#
# 土台: Docker Official Image の node。Node の major は CI (ci.yml の node-version) とアプリの package.json の engines と同じ 24。
# tag と digest (複数の arch の index) の両方で固める。上げるときは両方を一緒に替える。
FROM node:24.24.0-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS base
ENV NEXT_TELEMETRY_DISABLED=1

# 依存を lock のとおりに入れる。pnpm の版は package.json の packageManager から読む (版を書くのは 1 か所)
# pnpm の設定 (pnpm-workspace.yaml。公開から 7 日の版だけを解く。#106) も写し、CI と同じ設定で入れる
FROM base AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install -g "$(node -p "require('./package.json').packageManager")" \
 && pnpm install --frozen-lockfile

# build。NEXT_PUBLIC_* は build の時に JS と server.js の設定に焼き込まれる、ブラウザに配る公開の値 (秘密ではない)。
# サーバーの秘密 (R2_*・PASSCODE など) は build に要らないので、ここでは受け取らない (起動の時に環境変数で渡す)。
FROM deps AS builder
COPY . .
ARG NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN
ARG NEXT_PUBLIC_DEFAULT_CENTER_LNG
ARG NEXT_PUBLIC_DEFAULT_CENTER_LAT
ARG NEXT_PUBLIC_DEFAULT_ZOOM
ARG NEXT_PUBLIC_R2_PUBLIC_URL
# 必須の 2 つのどれかが空なら止める (欠けた値のまま焼き込まない)。
# 地図の既定の中心と縮尺の 3 つ (DEFAULT_CENTER_LNG・_LAT・DEFAULT_ZOOM) は任意: 渡せば使い、空か無ければ
# コードの既定の値 (src/lib/constants.ts の MAP_DEFAULTS) になる。今の本番も既定の値で動いている (#66)
RUN for name in NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN NEXT_PUBLIC_R2_PUBLIC_URL; do \
      [ -n "$(printenv "$name")" ] || { echo "build arg $name is required" >&2; exit 1; }; \
    done \
 && pnpm build

# 走らせる段。standalone の出力・.next/static・public だけを写す (pnpm と開発用の依存は入らない)
FROM base AS runner
# 土台に同梱の package manager (npm・npx・corepack・yarn・yarnpkg) を外す (#66。#48 の判定の表 J37)。
# この段は `node server.js` だけを走らせ、どれも使わない。外れていることは .github/workflows/ci.yml の job image (Check image (no push)) が確かめる (#69)
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-v*
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0
COPY --from=builder --chown=node:node /app/public ./public
COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
USER node
EXPOSE 3000
CMD ["node", "server.js"]
