# Levuvo Dialectic — application image (Fastify API + controller + built UI). Multi-arch (amd64/arm64) base images.
# The app is the trusted controller: it starts one hardened runner container per agent turn through the host
# Docker engine. Runner containers never receive the Docker socket, the app DB or other credentials.
ARG NODE_IMAGE=node:22-bookworm-slim
ARG DOCKER_CLI_IMAGE=docker:27-cli

FROM ${NODE_IMAGE} AS build
WORKDIR /opt/dialectic
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build:web && npm prune --omit=dev

FROM ${DOCKER_CLI_IMAGE} AS dockercli

FROM ${NODE_IMAGE}
COPY --from=dockercli /usr/local/bin/docker /usr/local/bin/docker
WORKDIR /opt/dialectic
COPY --from=build /opt/dialectic/node_modules ./node_modules
COPY --from=build /opt/dialectic/dist ./dist
COPY package.json ./
COPY server/src ./server/src
COPY poc/src ./poc/src
COPY poc/config ./poc/config
COPY poc/docker/seccomp-bwrap.json poc/docker/apparmor-dialectic-runner ./poc/docker/
# Part of the security fingerprint (egress allowlist default): the app must hash the same file as the PoC harness.
COPY deploy/compose.infra.yaml ./deploy/
COPY spec ./spec
ARG DIALECTIC_VERSION=1.0.0-rc.2
LABEL org.opencontainers.image.title="Levuvo Dialectic" org.opencontainers.image.version="${DIALECTIC_VERSION}"
ENV NODE_ENV=production DISABLE_TELEMETRY=1
HEALTHCHECK --interval=60s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+(process.env.DLX_PORT||8787)+'/api/health',{headers:{host:'127.0.0.1:'+(process.env.DLX_PORT||8787)}}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["node", "--disable-warning=ExperimentalWarning", "server/src/main.ts"]
