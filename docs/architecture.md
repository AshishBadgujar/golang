# Architecture

## Goal

The application is a protocol-first realtime direct chat system built around QUIC, HTTP/3, WebTransport, protobuf packets, and a single Go gateway. Chats are realtime-only and ephemeral; the server does not persist message history.

## System Shape

```text
Browser UI served by Go
  |
  | WebTransport over HTTP/3 over QUIC
  v
Gateway transport adapter
  |
  | length-prefixed protobuf ChatPacket frames
  v
Protocol dispatcher
  |
  +--> auth/session service
  +--> in-memory online user registry
```

## Go Project Shape

```text
cmd/gateway              executable entrypoint
internal/auth            guest profile/session validation
internal/config          runtime configuration
internal/protocol        binary framing
internal/transport       HTTP/3, WebTransport, user routing
internal/web/static      embedded browser UI
proto/chat/v1            protobuf schema
```

## Transport

The transport package owns connection lifecycle, WebTransport sessions, stream acceptance, stream closing, and backpressure at the network edge.

The current version uses `quic-go/webtransport-go` with a wrapped `http3.Server` and a `/chat` WebTransport endpoint.

The same Go process also serves the embedded browser UI over normal local HTTP on `127.0.0.1:5180`, so there is no Python static server and no separate frontend project.

## Protocol

The protocol package owns binary frame boundaries. A transport stream carries length-prefixed protobuf payloads:

```text
4 byte big-endian length | protobuf ChatPacket bytes
```

The protobuf schema is the application contract. JSON is not used for application transport.

## Stream Model

To keep the app easy to understand, the current version uses one WebTransport bidirectional stream per browser session. Every application message on that stream is a length-prefixed protobuf `ChatPacket`.

Later versions can split traffic across multiple QUIC streams, but this version keeps the path direct: browser stream to Go stream handler to direct user routing.

## Users And Contacts

The browser stores:

- local profile: user ID, username, avatar URL
- local contacts: friend user IDs and display metadata

The server stores only live connection state:

- user ID to active connection
- watched user ID to subscribed contacts

If the server restarts, online state is gone. Contacts stay because they are browser-local. Messages are never stored.

## Frontend

The browser UI is embedded into the Go binary and served from `internal/web/static`. It is plain HTML, CSS, and JavaScript split into:

- `transport`: WebTransport lifecycle
- `protocol`: binary frame helpers and a small schema-specific protobuf codec
- `state`: small store
- `ui`: DOM rendering

The UI opens a WebTransport session, sends protobuf packets, and updates contact/message/presence state from server packets.

## Concurrency Model

The backend model is:

- one session owner per WebTransport connection
- one read loop per accepted stream
- bounded outbound queue per session
- direct routing through an in-memory user registry
- non-blocking sends so slow clients do not block other users

## Future Distributed Path

The in-memory user registry can eventually become an adapter behind a routing interface:

- local in-memory routing
- Redis pub/sub for simple multi-gateway delivery
- NATS for event fanout
- shared TTL-backed presence state
- encrypted payload envelopes for E2EE
