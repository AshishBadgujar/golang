package config

import (
	"os"
	"strconv"
	"strings"
)

const (
	defaultHTTPAddr       = "127.0.0.1:5180"
	defaultHTTP3Addr      = ":4433"
	defaultMaxFrameBytes  = 16 << 20
	defaultClientQueueLen = 256
	defaultWTPath         = "/chat"
)

type Config struct {
	HTTPAddr         string
	HTTP3Addr        string
	CertFile         string
	KeyFile          string
	MaxFrameBytes    uint32
	ClientQueueLen   int
	WebTransportPath string
	AllowedOrigins   []string
}

func LoadFromEnv() Config {
	return Config{
		HTTPAddr:         envString("QUIC_CHAT_HTTP_ADDR", defaultHTTPAddr),
		HTTP3Addr:        envString("QUIC_CHAT_HTTP3_ADDR", defaultHTTP3Addr),
		CertFile:         envString("QUIC_CHAT_CERT_FILE", firstExisting("certs/localhost.pem", "../certs/localhost.pem")),
		KeyFile:          envString("QUIC_CHAT_KEY_FILE", firstExisting("certs/localhost-key.pem", "../certs/localhost-key.pem")),
		MaxFrameBytes:    envUint32("QUIC_CHAT_MAX_FRAME_BYTES", defaultMaxFrameBytes),
		ClientQueueLen:   envInt("QUIC_CHAT_CLIENT_QUEUE_LEN", defaultClientQueueLen),
		WebTransportPath: envString("QUIC_CHAT_WEBTRANSPORT_PATH", defaultWTPath),
		AllowedOrigins: envCSV("QUIC_CHAT_ALLOWED_ORIGINS", []string{
			"http://localhost:5180",
			"http://127.0.0.1:5180",
		}),
	}
}

func envString(key string, fallback string) string {
	value := os.Getenv(key)
	if value == "" {
		return fallback
	}
	return value
}

func envInt(key string, fallback int) int {
	value := os.Getenv(key)
	if value == "" {
		return fallback
	}

	parsed, err := strconv.Atoi(value)
	if err != nil || parsed <= 0 {
		return fallback
	}

	return parsed
}

func envUint32(key string, fallback uint32) uint32 {
	value := os.Getenv(key)
	if value == "" {
		return fallback
	}

	parsed, err := strconv.ParseUint(value, 10, 32)
	if err != nil || parsed == 0 {
		return fallback
	}

	return uint32(parsed)
}

func envCSV(key string, fallback []string) []string {
	value := os.Getenv(key)
	if value == "" {
		return fallback
	}

	parts := strings.Split(value, ",")
	result := make([]string, 0, len(parts))
	for _, part := range parts {
		trimmed := strings.TrimSpace(part)
		if trimmed != "" {
			result = append(result, trimmed)
		}
	}

	if len(result) == 0 {
		return fallback
	}

	return result
}

func firstExisting(paths ...string) string {
	for _, path := range paths {
		if _, err := os.Stat(path); err == nil {
			return path
		}
	}

	if len(paths) == 0 {
		return ""
	}

	return paths[0]
}
