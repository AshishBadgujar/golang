# Local Development

## Requirements

- Go 1.24 or newer
- Local TLS certificates for WebTransport

Optional tooling:

- `protoc-gen-go` for regenerating Go protobuf types

## Run

```sh
./scripts/create-local-cert.sh
go run ./cmd/gateway
```

The gateway:

- serves the embedded UI at `http://127.0.0.1:5180`
- exposes WebTransport at `https://localhost:4433/chat`
- exposes health checks at `/healthz`

Open:

```text
http://127.0.0.1:5180
```

Open the app and it will automatically create a local browser profile. The UI shows your user ID; copy that ID and share it with another browser/user. Add each other as friends to exchange realtime direct messages while both clients are connected.

## Certificates

The helper script prefers `mkcert` when available:

```sh
./scripts/create-local-cert.sh
```

If `mkcert` reports that its local CA is not installed, run:

```sh
mkcert -install
```

Without a trusted local certificate, browsers will usually reject the WebTransport connection even if the server is running correctly.

## Test

```sh
go test ./...
```

## Protobuf

After installing `protoc-gen-go`, generate Go protocol code from the repository root:

```sh
./scripts/generate-protobuf.sh
```

Generated code is intentionally ignored by git until the codegen path is finalized.

## Phase Verification Checklist

Phase 1:

- single Go project structure exists
- Go packages compile
- frame codec tests pass
- protobuf schema is present
- docs explain packet flow, stream lifecycle, concurrency, and setup

Phase 2:

- Go app serves embedded UI
- browser establishes WebTransport session
- server accepts session over HTTP/3
- control stream opens and closes cleanly
- binary length-prefixed frames are exchanged over WebTransport
- local certificate workflow is documented

Phase 3:

- generated protobuf types are used by client and server
- `ClientHello` and `ServerHello` are exchanged as binary packets
- invalid frames return typed protocol errors

Phase 4 and 5:

- a local profile is stored in browser `localStorage`
- friends are stored in browser `localStorage`
- direct messages route to live users by user ID
- media messages carry image, video, audio, or voice recording bytes inline
- presence and typing indicators are realtime-only
- messages are not saved
