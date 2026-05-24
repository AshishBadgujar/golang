package protocol

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
)

const FrameHeaderBytes = 4

var (
	ErrEmptyFrame      = errors.New("empty frame")
	ErrFrameTooLarge   = errors.New("frame too large")
	ErrIncompleteFrame = errors.New("incomplete frame")
)

func EncodeFrame(payload []byte, maxFrameBytes uint32) ([]byte, error) {
	if len(payload) == 0 {
		return nil, ErrEmptyFrame
	}
	if uint32(len(payload)) > maxFrameBytes {
		return nil, fmt.Errorf("%w: %d > %d", ErrFrameTooLarge, len(payload), maxFrameBytes)
	}

	frame := make([]byte, FrameHeaderBytes+len(payload))
	binary.BigEndian.PutUint32(frame[:FrameHeaderBytes], uint32(len(payload)))
	copy(frame[FrameHeaderBytes:], payload)

	return frame, nil
}

func DecodeFrame(reader io.Reader, maxFrameBytes uint32) ([]byte, error) {
	header := make([]byte, FrameHeaderBytes)
	if _, err := io.ReadFull(reader, header); err != nil {
		if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
			return nil, ErrIncompleteFrame
		}
		return nil, err
	}

	length := binary.BigEndian.Uint32(header)
	if length == 0 {
		return nil, ErrEmptyFrame
	}
	if length > maxFrameBytes {
		return nil, fmt.Errorf("%w: %d > %d", ErrFrameTooLarge, length, maxFrameBytes)
	}

	payload := make([]byte, length)
	if _, err := io.ReadFull(reader, payload); err != nil {
		if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
			return nil, ErrIncompleteFrame
		}
		return nil, err
	}

	return payload, nil
}
