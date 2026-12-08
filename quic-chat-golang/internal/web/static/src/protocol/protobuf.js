const WIRE_VARINT = 0;
const WIRE_LENGTH_DELIMITED = 2;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const payloadTypes = Object.freeze({
  clientHello: "clientHello",
  serverHello: "serverHello",
  error: "error",
  presenceSubscribe: "presenceSubscribe",
  directMessage: "directMessage",
  deliveryAck: "deliveryAck",
  presenceUpdate: "presenceUpdate",
  typingIndicator: "typingIndicator",
});

const payloadFields = Object.freeze({
  clientHello: 10,
  serverHello: 11,
  error: 12,
  presenceSubscribe: 20,
  directMessage: 30,
  deliveryAck: 31,
  presenceUpdate: 40,
  typingIndicator: 41,
});

export const deliveryStatus = Object.freeze({
  delivered: 1,
  offline: 2,
  failed: 3,
});

export const presenceStatus = Object.freeze({
  online: 1,
  offline: 2,
  away: 3,
});

export function encodeChatPacket(packet) {
  const fields = [];
  pushString(fields, 1, packet.packetId);
  pushVarint(fields, 2, packet.protocolVersion);
  pushVarint(fields, 3, packet.sentAtUnixMs);
  pushString(fields, 4, packet.sessionId);
  pushString(fields, 5, packet.peerUserId);

  const [payloadType, payload] = Object.entries(packet.payload ?? {})[0] ?? [];
  if (payloadType && payloadFields[payloadType]) {
    pushMessage(fields, payloadFields[payloadType], encodePayload(payloadType, payload));
  }

  return concat(fields);
}

export function decodeChatPacket(bytes) {
  const reader = createReader(bytes);
  const packet = {
    packetId: "",
    protocolVersion: 0,
    sentAtUnixMs: 0,
    sessionId: "",
    peerUserId: "",
    payload: {},
  };

  while (!reader.done()) {
    const { field, wire } = reader.key();
    switch (field) {
      case 1:
        packet.packetId = reader.string(wire);
        break;
      case 2:
        packet.protocolVersion = reader.varint(wire);
        break;
      case 3:
        packet.sentAtUnixMs = reader.varint(wire);
        break;
      case 4:
        packet.sessionId = reader.string(wire);
        break;
      case 5:
        packet.peerUserId = reader.string(wire);
        break;
      case 11:
        packet.payload.serverHello = decodeServerHello(reader.bytes(wire));
        break;
      case 12:
        packet.payload.error = decodeError(reader.bytes(wire));
        break;
      case 30:
        packet.payload.directMessage = decodeDirectMessage(reader.bytes(wire));
        break;
      case 31:
        packet.payload.deliveryAck = decodeDeliveryAck(reader.bytes(wire));
        break;
      case 40:
        packet.payload.presenceUpdate = decodePresenceUpdate(reader.bytes(wire));
        break;
      case 41:
        packet.payload.typingIndicator = decodeTypingIndicator(reader.bytes(wire));
        break;
      default:
        reader.skip(wire);
        break;
    }
  }

  return packet;
}

function encodePayload(type, payload) {
  switch (type) {
    case payloadTypes.clientHello:
      return encodeClientHello(payload);
    case payloadTypes.presenceSubscribe:
      return encodePresenceSubscribe(payload);
    case payloadTypes.directMessage:
      return encodeDirectMessage(payload);
    case payloadTypes.typingIndicator:
      return encodeTypingIndicator(payload);
    default:
      return new Uint8Array();
  }
}

function encodeClientHello(payload) {
  const fields = [];
  pushString(fields, 1, payload.username);
  pushString(fields, 2, payload.userId);
  pushString(fields, 3, payload.avatarUrl);
  return concat(fields);
}

function encodePresenceSubscribe(payload) {
  const fields = [];
  for (const userId of payload.userIds ?? []) {
    pushString(fields, 1, userId);
  }
  return concat(fields);
}

function encodeDirectMessage(payload) {
  const fields = [];
  pushString(fields, 1, payload.messageId);
  pushString(fields, 2, payload.fromUserId);
  pushString(fields, 3, payload.fromUsername);
  pushString(fields, 4, payload.toUserId);
  pushString(fields, 5, payload.body);
  pushVarint(fields, 6, payload.sentAtUnixMs);
  pushString(fields, 7, payload.fromAvatarUrl);
  pushBytes(fields, 8, payload.mediaData);
  pushString(fields, 9, payload.mediaMimeType);
  pushString(fields, 10, payload.mediaFileName);
  return concat(fields);
}

function encodeTypingIndicator(payload) {
  const fields = [];
  pushString(fields, 1, payload.userId);
  pushString(fields, 2, payload.username);
  pushString(fields, 3, payload.toUserId);
  pushBool(fields, 4, payload.isTyping);
  pushVarint(fields, 5, payload.sentAtUnixMs);
  pushString(fields, 6, payload.avatarUrl);
  return concat(fields);
}

function decodeServerHello(bytes) {
  const reader = createReader(bytes);
  const value = { sessionId: "", userId: "", protocolVersion: 0, username: "", avatarUrl: "" };
  while (!reader.done()) {
    const { field, wire } = reader.key();
    switch (field) {
      case 1:
        value.sessionId = reader.string(wire);
        break;
      case 2:
        value.userId = reader.string(wire);
        break;
      case 3:
        value.protocolVersion = reader.varint(wire);
        break;
      case 4:
        value.username = reader.string(wire);
        break;
      case 5:
        value.avatarUrl = reader.string(wire);
        break;
      default:
        reader.skip(wire);
        break;
    }
  }
  return value;
}

function decodeDirectMessage(bytes) {
  const reader = createReader(bytes);
  const value = {
    messageId: "",
    fromUserId: "",
    fromUsername: "",
    toUserId: "",
    body: "",
    sentAtUnixMs: 0,
    fromAvatarUrl: "",
    mediaData: new Uint8Array(),
    mediaMimeType: "",
    mediaFileName: "",
  };
  while (!reader.done()) {
    const { field, wire } = reader.key();
    switch (field) {
      case 1:
        value.messageId = reader.string(wire);
        break;
      case 2:
        value.fromUserId = reader.string(wire);
        break;
      case 3:
        value.fromUsername = reader.string(wire);
        break;
      case 4:
        value.toUserId = reader.string(wire);
        break;
      case 5:
        value.body = reader.string(wire);
        break;
      case 6:
        value.sentAtUnixMs = reader.varint(wire);
        break;
      case 7:
        value.fromAvatarUrl = reader.string(wire);
        break;
      case 8:
        value.mediaData = reader.bytes(wire);
        break;
      case 9:
        value.mediaMimeType = reader.string(wire);
        break;
      case 10:
        value.mediaFileName = reader.string(wire);
        break;
      default:
        reader.skip(wire);
        break;
    }
  }
  return value;
}

function decodeDeliveryAck(bytes) {
  const reader = createReader(bytes);
  const value = { messageId: "", toUserId: "", status: 0, detail: "" };
  while (!reader.done()) {
    const { field, wire } = reader.key();
    switch (field) {
      case 1:
        value.messageId = reader.string(wire);
        break;
      case 2:
        value.toUserId = reader.string(wire);
        break;
      case 3:
        value.status = reader.varint(wire);
        break;
      case 4:
        value.detail = reader.string(wire);
        break;
      default:
        reader.skip(wire);
        break;
    }
  }
  return value;
}

function decodePresenceUpdate(bytes) {
  const reader = createReader(bytes);
  const value = { userId: "", username: "", status: 0, updatedAtUnixMs: 0, avatarUrl: "" };
  while (!reader.done()) {
    const { field, wire } = reader.key();
    switch (field) {
      case 1:
        value.userId = reader.string(wire);
        break;
      case 2:
        value.username = reader.string(wire);
        break;
      case 3:
        value.status = reader.varint(wire);
        break;
      case 4:
        value.updatedAtUnixMs = reader.varint(wire);
        break;
      case 5:
        value.avatarUrl = reader.string(wire);
        break;
      default:
        reader.skip(wire);
        break;
    }
  }
  return value;
}

function decodeTypingIndicator(bytes) {
  const reader = createReader(bytes);
  const value = { userId: "", username: "", toUserId: "", isTyping: false, sentAtUnixMs: 0, avatarUrl: "" };
  while (!reader.done()) {
    const { field, wire } = reader.key();
    switch (field) {
      case 1:
        value.userId = reader.string(wire);
        break;
      case 2:
        value.username = reader.string(wire);
        break;
      case 3:
        value.toUserId = reader.string(wire);
        break;
      case 4:
        value.isTyping = reader.varint(wire) === 1;
        break;
      case 5:
        value.sentAtUnixMs = reader.varint(wire);
        break;
      case 6:
        value.avatarUrl = reader.string(wire);
        break;
      default:
        reader.skip(wire);
        break;
    }
  }
  return value;
}

function decodeError(bytes) {
  const reader = createReader(bytes);
  const value = { code: "", message: "", retryable: false };
  while (!reader.done()) {
    const { field, wire } = reader.key();
    switch (field) {
      case 1:
        value.code = reader.string(wire);
        break;
      case 2:
        value.message = reader.string(wire);
        break;
      case 3:
        value.retryable = reader.varint(wire) === 1;
        break;
      default:
        reader.skip(wire);
        break;
    }
  }
  return value;
}

function pushString(fields, field, value) {
  if (!value) return;
  fields.push(encodeKey(field, WIRE_LENGTH_DELIMITED));
  const bytes = textEncoder.encode(value);
  fields.push(encodeVarint(bytes.byteLength));
  fields.push(bytes);
}

function pushMessage(fields, field, bytes) {
  fields.push(encodeKey(field, WIRE_LENGTH_DELIMITED));
  fields.push(encodeVarint(bytes.byteLength));
  fields.push(bytes);
}

function pushBytes(fields, field, value) {
  if (!value || value.byteLength === 0) return;
  fields.push(encodeKey(field, WIRE_LENGTH_DELIMITED));
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  fields.push(encodeVarint(bytes.byteLength));
  fields.push(bytes);
}

function pushVarint(fields, field, value) {
  if (value === undefined || value === null || value === 0) return;
  fields.push(encodeKey(field, WIRE_VARINT));
  fields.push(encodeVarint(value));
}

function pushBool(fields, field, value) {
  if (!value) return;
  fields.push(encodeKey(field, WIRE_VARINT));
  fields.push(encodeVarint(1));
}

function encodeKey(field, wire) {
  return encodeVarint((field << 3) | wire);
}

function encodeVarint(value) {
  let current = BigInt(value);
  const bytes = [];
  while (current >= 0x80n) {
    bytes.push(Number((current & 0x7fn) | 0x80n));
    current >>= 7n;
  }
  bytes.push(Number(current));
  return Uint8Array.from(bytes);
}

function concat(chunks) {
  const length = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function createReader(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let offset = 0;

  return {
    done() {
      return offset >= bytes.byteLength;
    },
    key() {
      const raw = readVarint();
      return {
        field: raw >> 3,
        wire: raw & 7,
      };
    },
    varint(wire) {
      assertWire(wire, WIRE_VARINT);
      return readVarint();
    },
    string(wire) {
      return textDecoder.decode(this.bytes(wire));
    },
    bytes(wire) {
      assertWire(wire, WIRE_LENGTH_DELIMITED);
      const length = readVarint();
      const end = offset + length;
      if (end > bytes.byteLength) {
        throw new Error("protobuf message ended inside a length-delimited field");
      }
      const value = bytes.slice(offset, end);
      offset = end;
      return value;
    },
    skip(wire) {
      switch (wire) {
        case WIRE_VARINT:
          readVarint();
          return;
        case WIRE_LENGTH_DELIMITED: {
          const length = readVarint();
          offset += length;
          if (offset > bytes.byteLength) {
            throw new Error("protobuf skip moved past message end");
          }
          return;
        }
        default:
          throw new Error(`unsupported protobuf wire type ${wire}`);
      }
    },
  };

  function readVarint() {
    let shift = 0n;
    let result = 0n;

    while (offset < bytes.byteLength) {
      const byte = bytes[offset];
      offset += 1;
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) {
        const number = Number(result);
        if (!Number.isSafeInteger(number)) {
          throw new Error("protobuf varint is too large for JavaScript number");
        }
        return number;
      }
      shift += 7n;
    }

    throw new Error("protobuf varint ended unexpectedly");
  }
}

function assertWire(actual, expected) {
  if (actual !== expected) {
    throw new Error(`unexpected protobuf wire type ${actual}; expected ${expected}`);
  }
}
