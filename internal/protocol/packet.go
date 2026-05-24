package protocol

import (
	"io"

	chatv1 "quic-chat/internal/protobuf/gen/chat/v1"

	"google.golang.org/protobuf/proto"
)

func MarshalPacket(packet *chatv1.ChatPacket) ([]byte, error) {
	return proto.Marshal(packet)
}

func UnmarshalPacket(payload []byte) (*chatv1.ChatPacket, error) {
	var packet chatv1.ChatPacket
	if err := proto.Unmarshal(payload, &packet); err != nil {
		return nil, err
	}

	return &packet, nil
}

func WritePacket(writer io.Writer, packet *chatv1.ChatPacket, maxFrameBytes uint32) error {
	payload, err := MarshalPacket(packet)
	if err != nil {
		return err
	}

	frame, err := EncodeFrame(payload, maxFrameBytes)
	if err != nil {
		return err
	}

	_, err = writer.Write(frame)
	return err
}

func ReadPacket(reader io.Reader, maxFrameBytes uint32) (*chatv1.ChatPacket, error) {
	payload, err := DecodeFrame(reader, maxFrameBytes)
	if err != nil {
		return nil, err
	}

	return UnmarshalPacket(payload)
}
