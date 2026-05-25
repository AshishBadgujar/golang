import {
  deliveryStatus,
  presenceStatus,
} from "./protobuf.js";
import { createId } from "../utils/id.js";

export const PROTOCOL_VERSION = 1;

export function createClientHello({ username, userId, avatarUrl = "" }) {
  return basePacket({
    payload: {
      clientHello: {
        username,
        userId,
        avatarUrl,
      },
    },
  });
}

export function createPresenceSubscribe({ userIds, sessionId }) {
  return basePacket({
    sessionId,
    payload: {
      presenceSubscribe: {
        userIds,
      },
    },
  });
}

export function createDirectMessage({
  toUserId,
  body = "",
  sessionId,
  mediaData = new Uint8Array(),
  mediaMimeType = "",
  mediaFileName = "",
}) {
  return basePacket({
    sessionId,
    peerUserId: toUserId,
    payload: {
      directMessage: {
        messageId: createId(),
        toUserId,
        body,
        sentAtUnixMs: Date.now(),
        mediaData,
        mediaMimeType,
        mediaFileName,
      },
    },
  });
}

export function createTypingIndicator({ toUserId, isTyping, sessionId }) {
  return basePacket({
    sessionId,
    peerUserId: toUserId,
    payload: {
      typingIndicator: {
        toUserId,
        isTyping,
        sentAtUnixMs: Date.now(),
      },
    },
  });
}

export function statusName(status) {
  switch (status) {
    case presenceStatus.online:
      return "online";
    case presenceStatus.offline:
      return "offline";
    case presenceStatus.away:
      return "away";
    default:
      return "unknown";
  }
}

export function deliveryStatusName(status) {
  switch (status) {
    case deliveryStatus.delivered:
      return "delivered";
    case deliveryStatus.offline:
      return "offline";
    case deliveryStatus.failed:
      return "failed";
    default:
      return "unknown";
  }
}

function basePacket({ sessionId = "", peerUserId = "", payload }) {
  return {
    packetId: createId(),
    protocolVersion: PROTOCOL_VERSION,
    sentAtUnixMs: Date.now(),
    sessionId,
    peerUserId,
    payload,
  };
}
