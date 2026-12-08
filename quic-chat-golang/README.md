# QUIC Chat

A protocol-first realtime chat experiment built with **Go**, **QUIC**, **HTTP/3**, **WebTransport**, and **Protocol Buffers**.

QUIC Chat is intentionally small and educational. It is not a typical WebSocket chat app and it does not use JSON for application messages. The browser talks to a Go gateway over WebTransport, and every chat packet is encoded as binary protobuf.

The app currently behaves like a simple WhatsApp-style direct chat:

- the browser creates a local user ID automatically
- friends are added by user ID
- contacts are stored in `localStorage`
- messages are realtime-only
- chat history is not stored on the server or in a database

## Why This Exists

This project is for learning modern realtime transport design:

- QUIC connection behavior
- HTTP/3 server setup in Go
- WebTransport in the browser
- binary packet framing
- protobuf protocol design
- backpressure and bounded queues
- clean separation between transport, protocol, auth, web UI, and routing

It is deliberately more protocol-focused than product-focused.

## Features

- Plain HTML, CSS, and JavaScript frontend
- Single Go app serving both the UI and WebTransport gateway
- WebTransport endpoint at `/chat`
- HTTP/3 over QUIC using `quic-go`
- Protobuf `ChatPacket` envelope
- Length-prefixed binary frames
- Automatic local browser profile
- Direct user-to-user realtime messaging
- Online/offline presence
- Typing indicators
- Unread indicators
- Text messages
- Image, video, audio, and document messages
- Browser voice recording
- No database
- No WebSockets
- No JSON transport

## What It Is Not

This is not a production messenger yet.

Current limitations:

- no message persistence
- no offline message delivery
- no account system
- no encryption beyond local TLS
- no group chat
- no multi-device identity sync
- no reconnect replay
- no NAT traversal/media calling stack

Those are intentionally left out so the transport path stays easy to understand.

## Architecture

```text
Browser UI
  |
  | WebTransport
  | HTTP/3 over QUIC
  v
Go Gateway
  |
  | length-prefixed protobuf frames
  v
Protocol Dispatcher
  |
  +--> auth/session validation
  +--> in-memory online user registry
  +--> direct message routing
  +--> presence and typing fanout
```

The Go process has two local listeners:

```text
http://127.0.0.1:5180          browser UI
https://localhost:4433/chat    WebTransport endpoint
```

The frontend is embedded into the Go binary from `internal/web/static`, so there is no separate frontend server.

## Repository Layout

```text
.
├── cmd/gateway/                  Go executable entrypoint
├── internal/
│   ├── auth/                     local session validation
│   ├── config/                   runtime configuration
│   ├── protocol/                 binary packet framing
│   ├── protobuf/                 generated Go protobuf types
│   ├── transport/                HTTP/3 + WebTransport gateway
│   └── web/static/               embedded browser UI
├── proto/chat/v1/chat.proto      protobuf schema
├── scripts/                      local cert and protobuf helpers
└── docs/                         architecture and protocol notes
```

## Protocol Shape

Application messages use this pattern:

```text
4-byte big-endian length | protobuf ChatPacket bytes
```

The core protobuf envelope is:

```proto
message ChatPacket {
  string packet_id = 1;
  uint32 protocol_version = 2;
  int64 sent_at_unix_ms = 3;
  string session_id = 4;
  string peer_user_id = 5;

  oneof payload {
    ClientHello client_hello = 10;
    ServerHello server_hello = 11;
    Error error = 12;
    PresenceSubscribe presence_subscribe = 20;
    DirectMessage direct_message = 30;
    DeliveryAck delivery_ack = 31;
    PresenceUpdate presence_update = 40;
    TypingIndicator typing_indicator = 41;
  }
}
```

`DirectMessage` supports text and optional inline media bytes:

```proto
message DirectMessage {
  string message_id = 1;
  string from_user_id = 2;
  string from_username = 3;
  string to_user_id = 4;
  string body = 5;
  int64 sent_at_unix_ms = 6;
  string from_avatar_url = 7;
  bytes media_data = 8;
  string media_mime_type = 9;
  string media_file_name = 10;
}
```

The default maximum frame size is `16 MiB`.

## Requirements

- Go 1.24+
- A Chromium-based browser with WebTransport support
- Local TLS certificate trusted by the browser

Optional:

- `mkcert` for easier local certificate generation
- `buf` / `protoc-gen-go` if you want to regenerate protobuf code

## Run Locally

Create local certificates:

```sh
make certs
```

Start the app:

```sh
make run
```

Open:

```text
http://127.0.0.1:5180
```

If WebTransport fails to connect, the most common reason is that the browser does not trust the local certificate for `https://localhost:4433`.

If you use `mkcert`, install its local CA first:

```sh
mkcert -install
make certs
```

## Try It With Two Users

1. Open the app in two browser profiles, two browsers, or two machines that can reach the gateway.
2. Each browser automatically gets its own local user ID.
3. Copy User A's ID from the bottom-left profile bar.
4. Add User A as a friend in User B's browser.
5. Copy User B's ID and add it in User A's browser.
6. Send messages while both users are online.

Messages are live only. If a user is offline, the server returns an offline delivery acknowledgement instead of storing the message.

## Configuration

Runtime settings are controlled with environment variables:

| Variable | Default | Description |
| --- | --- | --- |
| `QUIC_CHAT_HTTP_ADDR` | `127.0.0.1:5180` | Local HTTP UI address |
| `QUIC_CHAT_HTTP3_ADDR` | `:4433` | HTTP/3 + WebTransport address |
| `QUIC_CHAT_CERT_FILE` | `certs/localhost.pem` | TLS certificate |
| `QUIC_CHAT_KEY_FILE` | `certs/localhost-key.pem` | TLS key |
| `QUIC_CHAT_WEBTRANSPORT_PATH` | `/chat` | WebTransport route |
| `QUIC_CHAT_MAX_FRAME_BYTES` | `16777216` | Maximum packet frame size |
| `QUIC_CHAT_CLIENT_QUEUE_LEN` | `256` | Outbound queue size per client |
| `QUIC_CHAT_ALLOWED_ORIGINS` | local UI origins | Comma-separated allowed origins |

## Development

Run tests:

```sh
make test
```

Regenerate protobuf code:

```sh
make proto
```

Useful docs:

- [Architecture](docs/architecture.md)
- [Protocol](docs/protocol.md)
- [Local Development](docs/development.md)

## Design Notes

The current version uses one bidirectional WebTransport stream per browser session. That keeps the mental model simple:

```text
browser event -> protobuf packet -> framed stream write -> Go gateway -> recipient queue -> framed stream write -> browser render
```

The backend uses an in-memory user registry and bounded outbound queues. Slow recipients do not block the gateway forever; packets can fail with delivery acknowledgements when a recipient is offline or overloaded.

## Roadmap

Possible next steps:

- reconnect and session recovery
- contact import/export
- better delivery states
- encrypted message envelopes
- group chats
- Redis/NATS-backed multi-gateway routing
- persistent optional message history
- richer media metadata
- protocol version negotiation

## License

Add a license before publishing if you want others to reuse the project.
