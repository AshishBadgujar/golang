package protocol

import (
	"bytes"
	"errors"
	"testing"
)

func TestEncodeDecodeFrame(t *testing.T) {
	payload := []byte("protobuf-bytes")

	frame, err := EncodeFrame(payload, 1024)
	if err != nil {
		t.Fatalf("EncodeFrame returned error: %v", err)
	}

	decoded, err := DecodeFrame(bytes.NewReader(frame), 1024)
	if err != nil {
		t.Fatalf("DecodeFrame returned error: %v", err)
	}

	if !bytes.Equal(decoded, payload) {
		t.Fatalf("decoded payload mismatch: got %q want %q", decoded, payload)
	}
}

func TestEncodeFrameRejectsOversizedPayload(t *testing.T) {
	_, err := EncodeFrame([]byte("too-big"), 3)
	if !errors.Is(err, ErrFrameTooLarge) {
		t.Fatalf("expected ErrFrameTooLarge, got %v", err)
	}
}

func TestDecodeFrameRejectsOversizedPayload(t *testing.T) {
	frame, err := EncodeFrame([]byte("too-big"), 1024)
	if err != nil {
		t.Fatalf("EncodeFrame returned error: %v", err)
	}

	_, err = DecodeFrame(bytes.NewReader(frame), 3)
	if !errors.Is(err, ErrFrameTooLarge) {
		t.Fatalf("expected ErrFrameTooLarge, got %v", err)
	}
}
