import { createFrameReader, encodeFrame } from "../protocol/framing.js";
import { createClientHello } from "../protocol/packets.js";
import { decodeChatPacket, encodeChatPacket } from "../protocol/protobuf.js";

export class WebTransportClient {
  #transport = null;
  #writer = null;
  #reader = null;
  #sessionId = "";
  #onStatusChange;
  #onPacket;

  constructor({ onStatusChange, onPacket }) {
    this.#onStatusChange = onStatusChange;
    this.#onPacket = onPacket;
  }

  get sessionId() {
    return this.#sessionId;
  }

  get connected() {
    return Boolean(this.#transport && this.#writer);
  }

  async connect({ url, username, userId, avatarUrl = "" }) {
    if (!("WebTransport" in window)) {
      this.#setStatus("unsupported");
      return false;
    }

    this.#setStatus("connecting");

    try {
      this.#transport = new WebTransport(url, webTransportOptions());
      await this.#transport.ready;

      const stream = await this.#transport.createBidirectionalStream();
      this.#writer = stream.writable.getWriter();
      this.#reader = stream.readable.getReader();
      this.#readLoop(this.#reader);

      await this.sendPacket(
        createClientHello({
          username,
          userId,
          avatarUrl,
        }),
      );

      this.#setStatus("connected");

      this.#transport.closed
        .then(() => this.#handleClosed())
        .catch(() => this.#handleClosed());
      return true;
    } catch (error) {
      console.error("WebTransport connection failed", error);
      this.#setStatus("failed");
      return false;
    }
  }

  async sendPacket(packet) {
    if (!this.#writer) {
      throw new Error("WebTransport stream is not open");
    }

    const payload = encodeChatPacket(packet);
    await this.#writer.write(encodeFrame(payload));
  }

  async close() {
    if (this.#writer) {
      await this.#writer.close();
      this.#writer.releaseLock();
      this.#writer = null;
    }
    if (this.#reader) {
      this.#reader.releaseLock();
      this.#reader = null;
    }
    if (this.#transport) {
      this.#transport.close();
      this.#transport = null;
    }
    this.#handleClosed();
  }

  async #readLoop(reader) {
    const frameReader = createFrameReader(reader);

    try {
      for (;;) {
        const payload = await frameReader.readPayload();
        const packet = decodeChatPacket(payload);
        if (packet.payload.serverHello) {
          this.#sessionId = packet.payload.serverHello.sessionId;
        }
        this.#onPacket?.(packet);
      }
    } catch (error) {
      if (this.#transport) {
        console.warn("WebTransport read loop ended", error);
      }
      this.#handleClosed();
    }
  }

  #handleClosed() {
    this.#transport = null;
    this.#writer = null;
    this.#reader = null;
    this.#sessionId = "";
    this.#setStatus("disconnected");
  }

  #setStatus(status) {
    this.#onStatusChange?.(status);
  }
}

function webTransportOptions() {
  const hash = window.QUIC_CHAT_CONFIG?.serverCertificateHash;
  if (!hash) {
    return {};
  }

  return {
    serverCertificateHashes: [
      {
        algorithm: "sha-256",
        value: base64ToBytes(hash),
      },
    ],
  };
}

function base64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}
