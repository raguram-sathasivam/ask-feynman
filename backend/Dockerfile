# syntax=docker/dockerfile:1

# ---- build the container backend (linux) ----
FROM golang:1.27-alpine AS build
WORKDIR /src
COPY go.mod ./
COPY cmd ./cmd
COPY internal ./internal
# BUILD_TAGS is empty for production. The test image passes "mockupstream".
ARG BUILD_TAGS=""
ARG VERSION=dev
RUN CGO_ENABLED=0 go build -trimpath -tags "${BUILD_TAGS}" \
      -ldflags "-s -w -X main.version=${VERSION}" \
      -o /out/ask-feynman ./cmd/ask-feynman

# ---- cross-compile the macOS native messaging launcher ----
FROM build AS launcher-build
ARG LAUNCHER_ARCH=arm64
RUN CGO_ENABLED=0 GOOS=darwin GOARCH=${LAUNCHER_ARCH} go build -trimpath \
      -ldflags "-s -w" -o /out/ask-feynman-host ./cmd/ask-feynman-host

# `docker build --target launcher --output type=local,dest=DIR backend`
FROM scratch AS launcher
COPY --from=launcher-build /out/ask-feynman-host /ask-feynman-host

# ---- runtime: static binary, CA certificates, non-root, nothing else ----
FROM gcr.io/distroless/static-debian13:nonroot AS runtime
COPY --from=build /out/ask-feynman /app/ask-feynman
USER 65532:65532
ENTRYPOINT ["/app/ask-feynman"]
CMD ["serve"]
