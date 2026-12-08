const HEADER_BYTES = 4;

export function encodeFrame(payload) {
  if (!(payload instanceof Uint8Array)) {
    throw new TypeError("payload must be a Uint8Array");
  }
  if (payload.byteLength === 0) {
    throw new Error("cannot encode an empty frame");
  }

  const frame = new Uint8Array(HEADER_BYTES + payload.byteLength);
  const view = new DataView(frame.buffer);
  view.setUint32(0, payload.byteLength, false);
  frame.set(payload, HEADER_BYTES);

  return frame;
}

export function decodeFrame(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.byteLength < HEADER_BYTES) {
    throw new Error("incomplete frame header");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = view.getUint32(0, false);
  const end = HEADER_BYTES + length;

  if (length === 0) {
    throw new Error("empty frame");
  }
  if (bytes.byteLength < end) {
    throw new Error("incomplete frame payload");
  }

  return bytes.slice(HEADER_BYTES, end);
}

export async function readFrame(reader) {
  const frameReader = createFrameReader(reader);
  const payload = await frameReader.readPayload();
  return encodeFrame(payload);
}

export function createFrameReader(reader) {
  let buffer = new Uint8Array();

  return {
    async readPayload() {
      for (;;) {
        const payload = tryReadPayload();
        if (payload) {
          return payload;
        }

        const { value, done } = await reader.read();
        if (done) {
          throw new Error("stream closed before a complete frame arrived");
        }

        buffer = append(buffer, value);
      }
    },
  };

  function tryReadPayload() {
    if (buffer.byteLength < HEADER_BYTES) {
      return null;
    }

    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const length = view.getUint32(0, false);
    const end = HEADER_BYTES + length;
    if (length === 0) {
      throw new Error("empty frame");
    }
    if (buffer.byteLength < end) {
      return null;
    }

    const payload = buffer.slice(HEADER_BYTES, end);
    buffer = buffer.slice(end);
    return payload;
  }
}

function append(left, right) {
  if (left.byteLength === 0) {
    return right;
  }

  const merged = new Uint8Array(left.byteLength + right.byteLength);
  merged.set(left, 0);
  merged.set(right, left.byteLength);
  return merged;
}

export async function readFrameLegacy(reader) {
  const chunks = [];
  let totalLength = 0;
  let expectedLength = null;

  for (;;) {
    const { value, done } = await reader.read();
    if (done) {
      throw new Error("stream closed before a complete frame arrived");
    }

    chunks.push(value);
    totalLength += value.byteLength;

    const buffered = concatChunks(chunks, totalLength);
    if (expectedLength === null && buffered.byteLength >= HEADER_BYTES) {
      const view = new DataView(buffered.buffer, buffered.byteOffset, buffered.byteLength);
      expectedLength = view.getUint32(0, false);
    }

    if (expectedLength !== null && buffered.byteLength >= HEADER_BYTES + expectedLength) {
      return buffered.slice(0, HEADER_BYTES + expectedLength);
    }
  }
}

function concatChunks(chunks, totalLength) {
  if (chunks.length === 1) {
    return chunks[0];
  }

  const buffered = new Uint8Array(totalLength);
  let offset = 0;

  for (const chunk of chunks) {
    buffered.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return buffered;
}
