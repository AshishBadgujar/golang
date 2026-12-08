#!/usr/bin/env sh
set -eu

if ! command -v protoc >/dev/null 2>&1; then
  echo "protoc is required to generate protobuf code." >&2
  exit 1
fi

if ! command -v protoc-gen-go >/dev/null 2>&1; then
  if [ -x "$HOME/go/bin/protoc-gen-go" ]; then
    PLUGIN_ARG="--plugin=protoc-gen-go=$HOME/go/bin/protoc-gen-go"
  else
    echo "protoc-gen-go is required to generate Go protobuf code." >&2
    echo "Install it with: go install google.golang.org/protobuf/cmd/protoc-gen-go@latest" >&2
    exit 1
  fi
else
  PLUGIN_ARG=""
fi

mkdir -p internal/protobuf/gen
protoc ${PLUGIN_ARG} \
  --go_out=internal/protobuf/gen \
  --go_opt=paths=source_relative \
  -I proto \
  proto/chat/v1/chat.proto
