package transport

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"io"
	"log/slog"
	"math/big"
	"net"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	webtransport "github.com/quic-go/webtransport-go"
	"quic-chat/internal/config"
	chatv1 "quic-chat/internal/protobuf/gen/chat/v1"
	"quic-chat/internal/protocol"
)

func TestGatewayAcceptsWebTransportStreamProbe(t *testing.T) {
	certFile, keyFile := writeTestCertificate(t)
	addr := freeUDPAddr(t)
	httpAddr := freeTCPAddr(t)

	cfg := config.Config{
		HTTPAddr:         httpAddr,
		HTTP3Addr:        addr,
		CertFile:         certFile,
		KeyFile:          keyFile,
		MaxFrameBytes:    1024,
		ClientQueueLen:   8,
		WebTransportPath: "/chat",
		AllowedOrigins:   []string{"https://localhost"},
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	errCh := make(chan error, 1)
	go func() {
		logger := slog.New(slog.NewTextHandler(io.Discard, nil))
		errCh <- NewGateway(cfg, logger).Run(ctx)
	}()

	dialer := webtransport.Dialer{
		TLSClientConfig: &tls.Config{InsecureSkipVerify: true},
	}
	defer func() {
		if err := dialer.Close(); err != nil {
			t.Fatalf("closing dialer: %v", err)
		}
	}()

	aliceSession, aliceStream, aliceHello := connectTestClient(t, ctx, &dialer, "https://"+addr+"/chat", cfg.MaxFrameBytes, "alice", "user_alice")
	defer func() {
		if err := aliceSession.CloseWithError(0, "test complete"); err != nil {
			t.Fatalf("closing alice session: %v", err)
		}
	}()

	if aliceHello.GetServerHello().GetSessionId() == "" {
		t.Fatal("server hello did not include session id")
	}
	if got := aliceHello.GetServerHello().GetUserId(); got != "user_alice" {
		t.Fatalf("server hello user mismatch: got %q", got)
	}

	bobSession, bobStream, _ := connectTestClient(t, ctx, &dialer, "https://"+addr+"/chat", cfg.MaxFrameBytes, "bob", "user_bob")
	defer func() {
		if err := bobSession.CloseWithError(0, "test complete"); err != nil {
			t.Fatalf("closing bob session: %v", err)
		}
	}()

	subscribe := &chatv1.ChatPacket{
		PacketId:        "test_subscribe",
		ProtocolVersion: 1,
		SentAtUnixMs:    time.Now().UnixMilli(),
		SessionId:       aliceHello.GetServerHello().GetSessionId(),
		Payload: &chatv1.ChatPacket_PresenceSubscribe{
			PresenceSubscribe: &chatv1.PresenceSubscribe{
				UserIds: []string{"user_bob"},
			},
		},
	}
	if err := protocol.WritePacket(aliceStream, subscribe, cfg.MaxFrameBytes); err != nil {
		t.Fatalf("writing presence subscribe packet: %v", err)
	}

	presence := readUntil(t, aliceStream, cfg.MaxFrameBytes, func(packet *chatv1.ChatPacket) bool {
		return packet.GetPresenceUpdate().GetUserId() == "user_bob"
	})
	if presence.GetPresenceUpdate().GetStatus() != chatv1.PresenceUpdate_STATUS_ONLINE {
		t.Fatalf("bob should be online, got %s", presence.GetPresenceUpdate().GetStatus())
	}

	chat := &chatv1.ChatPacket{
		PacketId:        "test_chat",
		ProtocolVersion: 1,
		SentAtUnixMs:    time.Now().UnixMilli(),
		PeerUserId:      "user_bob",
		SessionId:       aliceHello.GetServerHello().GetSessionId(),
		Payload: &chatv1.ChatPacket_DirectMessage{
			DirectMessage: &chatv1.DirectMessage{
				ToUserId:     "user_bob",
				Body:         "hello over protobuf",
				SentAtUnixMs: time.Now().UnixMilli(),
			},
		},
	}
	if err := protocol.WritePacket(aliceStream, chat, cfg.MaxFrameBytes); err != nil {
		t.Fatalf("writing direct message packet: %v", err)
	}

	delivered := readUntil(t, bobStream, cfg.MaxFrameBytes, func(packet *chatv1.ChatPacket) bool {
		return packet.GetDirectMessage() != nil
	})
	if got := delivered.GetDirectMessage().GetBody(); got != "hello over protobuf" {
		t.Fatalf("chat body mismatch: got %q", got)
	}
	if got := delivered.GetDirectMessage().GetFromUserId(); got != "user_alice" {
		t.Fatalf("sender mismatch: got %q", got)
	}

	body := fetchWithRetry(t, "http://"+httpAddr+"/")
	if !strings.Contains(body, "QUIC Chat") {
		t.Fatalf("embedded UI response did not contain app title: %q", body)
	}

	cancel()
	select {
	case err := <-errCh:
		if err != nil {
			t.Fatalf("gateway returned error: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("gateway did not shut down")
	}
}

func readUntil(t *testing.T, stream io.Reader, maxFrameBytes uint32, matches func(*chatv1.ChatPacket) bool) *chatv1.ChatPacket {
	t.Helper()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		packet, err := protocol.ReadPacket(stream, maxFrameBytes)
		if err != nil {
			t.Fatalf("reading packet: %v", err)
		}
		if matches(packet) {
			return packet
		}
	}

	t.Fatal("timed out waiting for expected packet")
	return nil
}

func connectTestClient(
	t *testing.T,
	ctx context.Context,
	dialer *webtransport.Dialer,
	url string,
	maxFrameBytes uint32,
	username string,
	userID string,
) (*webtransport.Session, *webtransport.Stream, *chatv1.ChatPacket) {
	t.Helper()

	session := dialWebTransportWithRetry(t, dialer, url)
	stream, err := session.OpenStreamSync(ctx)
	if err != nil {
		t.Fatalf("opening bidirectional stream: %v", err)
	}

	hello := &chatv1.ChatPacket{
		PacketId:        "test_hello_" + userID,
		ProtocolVersion: 1,
		SentAtUnixMs:    time.Now().UnixMilli(),
		Payload: &chatv1.ChatPacket_ClientHello{
			ClientHello: &chatv1.ClientHello{
				Username: username,
				UserId:   userID,
			},
		},
	}
	if err := protocol.WritePacket(stream, hello, maxFrameBytes); err != nil {
		t.Fatalf("writing client hello packet: %v", err)
	}

	serverHello := readUntil(t, stream, maxFrameBytes, func(packet *chatv1.ChatPacket) bool {
		return packet.GetServerHello() != nil
	})

	return session, stream, serverHello
}

func fetchWithRetry(t *testing.T, url string) string {
	t.Helper()

	client := http.Client{Timeout: 500 * time.Millisecond}
	deadline := time.Now().Add(3 * time.Second)
	var lastErr error

	for time.Now().Before(deadline) {
		resp, err := client.Get(url)
		if err != nil {
			lastErr = err
			time.Sleep(50 * time.Millisecond)
			continue
		}

		defer resp.Body.Close()
		body, err := io.ReadAll(resp.Body)
		if err != nil {
			t.Fatalf("reading embedded UI response: %v", err)
		}
		if resp.StatusCode == http.StatusOK {
			return string(body)
		}

		lastErr = errors.New(resp.Status)
		time.Sleep(50 * time.Millisecond)
	}

	t.Fatalf("fetching embedded UI: %v", lastErr)
	return ""
}

func dialWebTransportWithRetry(t *testing.T, dialer *webtransport.Dialer, url string) *webtransport.Session {
	t.Helper()

	deadline := time.Now().Add(3 * time.Second)
	var lastErr error

	for time.Now().Before(deadline) {
		ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
		_, session, err := dialer.Dial(ctx, url, nil)
		cancel()
		if err == nil {
			return session
		}

		lastErr = err
		time.Sleep(50 * time.Millisecond)
	}

	t.Fatalf("dialing webtransport session: %v", lastErr)
	return nil
}

func writeTestCertificate(t *testing.T) (string, string) {
	t.Helper()

	privateKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("generating private key: %v", err)
	}

	serialNumber, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		t.Fatalf("generating serial number: %v", err)
	}

	template := x509.Certificate{
		SerialNumber: serialNumber,
		Subject: pkix.Name{
			CommonName: "localhost",
		},
		NotBefore:             time.Now().Add(-time.Minute),
		NotAfter:              time.Now().Add(time.Hour),
		KeyUsage:              x509.KeyUsageKeyEncipherment | x509.KeyUsageDigitalSignature,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
		DNSNames:              []string{"localhost"},
		IPAddresses:           []net.IP{net.ParseIP("127.0.0.1")},
	}

	der, err := x509.CreateCertificate(rand.Reader, &template, &template, &privateKey.PublicKey, privateKey)
	if err != nil {
		t.Fatalf("creating certificate: %v", err)
	}

	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(privateKey)})

	dir := t.TempDir()
	certFile := dir + "/localhost.pem"
	keyFile := dir + "/localhost-key.pem"

	if err := os.WriteFile(certFile, certPEM, 0600); err != nil {
		t.Fatalf("writing certificate: %v", err)
	}
	if err := os.WriteFile(keyFile, keyPEM, 0600); err != nil {
		t.Fatalf("writing private key: %v", err)
	}

	return certFile, keyFile
}

func freeUDPAddr(t *testing.T) string {
	t.Helper()

	addr, err := net.ResolveUDPAddr("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("resolving udp address: %v", err)
	}

	conn, err := net.ListenUDP("udp", addr)
	if err != nil {
		t.Fatalf("listening on temporary udp address: %v", err)
	}
	defer func() {
		if closeErr := conn.Close(); closeErr != nil && !errors.Is(closeErr, net.ErrClosed) {
			t.Fatalf("closing temporary udp listener: %v", closeErr)
		}
	}()

	return conn.LocalAddr().String()
}

func freeTCPAddr(t *testing.T) string {
	t.Helper()

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listening on temporary tcp address: %v", err)
	}
	defer func() {
		if closeErr := listener.Close(); closeErr != nil && !errors.Is(closeErr, net.ErrClosed) {
			t.Fatalf("closing temporary tcp listener: %v", closeErr)
		}
	}()

	return listener.Addr().String()
}
