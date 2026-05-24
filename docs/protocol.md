# Protocol

## Transport

The browser communicates with the Go gateway using WebTransport over HTTP/3 over QUIC. WebSockets are intentionally out of scope.

## Packet Encoding

Every application message is a protobuf `chat.v1.ChatPacket` encoded as binary bytes.

Each stream frame uses:

```text
uint32 length, big-endian
protobuf ChatPacket payload
```

The default maximum frame size is 16 MiB. Oversized frames are rejected before protobuf decoding.

## Packet Envelope

`ChatPacket` contains metadata and a typed `oneof` payload:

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

This keeps the transport strongly typed and extensible without JSON.

## Current Transport Flow

1. Browser establishes a WebTransport session at `/chat`.
2. Browser opens one bidirectional stream.
3. Browser sends a length-prefixed protobuf `ClientHello`.
4. Server registers the user ID as online and replies with `ServerHello`.
5. Browser sends `PresenceSubscribe` for locally stored contacts.
6. Server sends `PresenceUpdate` packets for online contacts.
7. Client sends `DirectMessage` packets to a peer user ID.
8. Server routes the message to the recipient if connected and echoes it to the sender.
9. Server sends `DeliveryAck` to the sender.

Messages remain realtime-only; the server does not save chat history.

`DirectMessage` can carry text, media bytes, or both. Media is sent inline as protobuf `bytes` with MIME type and file name metadata, then rendered by the receiving browser from memory.

## Direct Message Flow

1. User A adds User B's ID to local contacts.
2. User A subscribes to User B presence.
3. User A sends `DirectMessage(to_user_id = B)`.
4. Gateway looks up B in the in-memory online user registry.
5. If B is online, gateway writes the message to B's outbound queue and echoes it to A.
6. If B is offline, gateway returns `DeliveryAck(STATUS_OFFLINE)`.

## Presence Flow

Presence is live server state, not localStorage truth.

- Browser stores contacts locally.
- Browser asks the server to watch those user IDs.
- Server sends online/offline updates only for currently watched contacts.
- If the gateway restarts, every user reconnects and presence is rebuilt from active WebTransport sessions.

## Backpressure

Each connected session has a bounded outbound queue. Fanout never blocks forever on a slow client. If a queue is full, the gateway drops the outbound packet and returns a failure ack where appropriate.

## Compatibility

The envelope includes `protocol_version`. Breaking protocol changes should increment the version and fail fast with a typed `Error` packet when a client is incompatible.
