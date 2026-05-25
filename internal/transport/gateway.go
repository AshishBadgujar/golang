package transport

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/quic-go/quic-go/http3"
	webtransport "github.com/quic-go/webtransport-go"
	"quic-chat/internal/auth"
	"quic-chat/internal/config"
	"quic-chat/internal/protocol"
	"quic-chat/internal/web"
)

const streamWriteTimeout = 5 * time.Second

type Gateway struct {
	cfg    config.Config
	logger *slog.Logger
	hub    *realtimeHub
}

func NewGateway(cfg config.Config, logger *slog.Logger) *Gateway {
	return &Gateway{
		cfg:    cfg,
		logger: logger,
		hub:    newRealtimeHub(logger.With("component", "hub")),
	}
}

func (g *Gateway) Run(ctx context.Context) error {
	h3Mux := http.NewServeMux()

	h3Server := &http3.Server{
		Addr: g.cfg.HTTP3Addr,
		TLSConfig: http3.ConfigureTLSConfig(&tls.Config{
			MinVersion: tls.VersionTLS13,
		}),
		Handler: h3Mux,
		Logger:  g.logger.With("component", "http3"),
	}
	webtransport.ConfigureHTTP3Server(h3Server)

	wtServer := &webtransport.Server{
		H3:          h3Server,
		CheckOrigin: g.checkOrigin,
	}

	h3Mux.HandleFunc("/healthz", g.handleHealth)
	h3Mux.HandleFunc("/config.js", g.handleConfigJS)
	h3Mux.HandleFunc(g.cfg.WebTransportPath, func(w http.ResponseWriter, r *http.Request) {
		g.handleWebTransport(w, r, wtServer)
	})
	h3Mux.Handle("/", web.Handler())

	httpServer := &http.Server{
		Addr:              g.cfg.HTTPAddr,
		Handler:           g.httpHandler(),
		ReadHeaderTimeout: 5 * time.Second,
	}

	g.logger.Info(
		"starting quic chat gateway",
		"http_addr", g.cfg.HTTPAddr,
		"http3_addr", g.cfg.HTTP3Addr,
		"cert_file", g.cfg.CertFile,
		"webtransport_path", g.cfg.WebTransportPath,
		"max_frame_bytes", g.cfg.MaxFrameBytes,
		"client_queue_len", g.cfg.ClientQueueLen,
	)

	errCh := make(chan error, 2)
	go func() {
		errCh <- wrapServerError("http3 server", wtServer.ListenAndServeTLS(g.cfg.CertFile, g.cfg.KeyFile))
	}()

	if g.cfg.HTTPAddr != "" {
		go func() {
			g.logger.Info("serving embedded web ui", "http_addr", g.cfg.HTTPAddr)
			errCh <- wrapServerError("http server", httpServer.ListenAndServe())
		}()
	}

	select {
	case <-ctx.Done():
		g.logger.Info("gateway shutdown requested")
		if err := wtServer.Close(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			return fmt.Errorf("close webtransport server: %w", err)
		}
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		if err := httpServer.Shutdown(shutdownCtx); err != nil && !errors.Is(err, http.ErrServerClosed) {
			return fmt.Errorf("shutdown http server: %w", err)
		}

		select {
		case err := <-errCh:
			if err != nil && !isExpectedServerStop(err) {
				return err
			}
		case <-time.After(2 * time.Second):
			g.logger.Warn("gateway shutdown timed out waiting for listener exit")
		}
	case err := <-errCh:
		if err != nil && !isExpectedServerStop(err) {
			return err
		}
	}

	return nil
}

func (g *Gateway) httpHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", g.handleHealth)
	mux.HandleFunc("/config.js", g.handleConfigJS)
	mux.Handle("/", web.Handler())
	return mux
}

func (g *Gateway) handleHealth(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte("ok\n"))
}

func (g *Gateway) handleConfigJS(w http.ResponseWriter, r *http.Request) {
	hash, err := certificateHash(g.cfg.CertFile, g.cfg.KeyFile)
	if err != nil {
		g.logger.Warn("failed to compute webtransport certificate hash", "error", err)
		http.Error(w, "certificate hash unavailable", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
	_, _ = fmt.Fprintf(
		w,
		"window.QUIC_CHAT_CONFIG = { gatewayUrl: %q, serverCertificateHash: %q };\n",
		g.gatewayURL(r),
		hash,
	)
}

func (g *Gateway) gatewayURL(r *http.Request) string {
	host := r.Host
	if requestHost, _, err := net.SplitHostPort(r.Host); err == nil {
		host = requestHost
	}

	port := "443"
	if _, configuredPort, err := net.SplitHostPort(g.cfg.HTTP3Addr); err == nil && configuredPort != "" {
		port = configuredPort
	} else if strings.HasPrefix(g.cfg.HTTP3Addr, ":") {
		port = strings.TrimPrefix(g.cfg.HTTP3Addr, ":")
	}

	if port == "443" {
		return "https://" + host + g.cfg.WebTransportPath
	}
	return "https://" + net.JoinHostPort(host, port) + g.cfg.WebTransportPath
}

func (g *Gateway) handleWebTransport(w http.ResponseWriter, r *http.Request, server *webtransport.Server) {
	session, err := server.Upgrade(w, r)
	if err != nil {
		g.logger.Warn("webtransport upgrade failed", "error", err, "remote_addr", r.RemoteAddr)
		return
	}

	g.logger.Info(
		"webtransport session accepted",
		"remote_addr", session.RemoteAddr().String(),
		"application_protocol", session.SessionState().ApplicationProtocol,
	)

	go g.acceptBidirectionalStreams(session)
}

func (g *Gateway) acceptBidirectionalStreams(session *webtransport.Session) {
	ctx := session.Context()

	for {
		stream, err := session.AcceptStream(ctx)
		if err != nil {
			g.logger.Info("webtransport session stream accept loop ended", "error", err)
			return
		}

		go g.handleBidirectionalStream(ctx, session, stream)
	}
}

func (g *Gateway) handleBidirectionalStream(ctx context.Context, session *webtransport.Session, stream *webtransport.Stream) {
	g.logger.Info("bidirectional stream accepted", "remote_addr", session.RemoteAddr().String())

	packet, err := protocol.ReadPacket(stream, g.cfg.MaxFrameBytes)
	if err != nil {
		g.logger.Warn("failed to read client hello", "error", err)
		_ = stream.Close()
		return
	}

	hello := packet.GetClientHello()
	if hello == nil {
		g.logger.Warn("first packet was not client hello")
		_ = stream.Close()
		return
	}

	client, err := g.hub.connect(hello.GetUsername(), hello.GetUserId(), hello.GetAvatarUrl(), g.cfg.ClientQueueLen)
	if err != nil {
		g.logger.Warn("guest auth failed", "error", err)
		_ = protocol.WritePacket(stream, g.hub.errorPacket("auth_failed", authErrorMessage(err), false), g.cfg.MaxFrameBytes)
		_ = stream.Close()
		return
	}
	defer func() {
		g.hub.disconnect(client)
		if err := stream.Close(); err != nil {
			g.logger.Debug("stream close returned error", "error", err)
		}
	}()

	writeDone := make(chan struct{})
	go g.writePackets(ctx, stream, client, writeDone)

	for {
		packet, err := protocol.ReadPacket(stream, g.cfg.MaxFrameBytes)
		if err != nil {
			g.logger.Info("bidirectional stream read loop ended", "error", err)
			return
		}

		g.hub.handlePacket(client, packet)

		select {
		case <-ctx.Done():
			return
		case <-writeDone:
			return
		default:
		}
	}
}

func (g *Gateway) writePackets(ctx context.Context, stream *webtransport.Stream, client *clientSession, done chan<- struct{}) {
	defer close(done)

	for {
		select {
		case <-ctx.Done():
			return
		case <-client.done:
			return
		case packet := <-client.send:
			if err := stream.SetWriteDeadline(time.Now().Add(streamWriteTimeout)); err != nil {
				g.logger.Warn("failed to set stream write deadline", "error", err)
				return
			}
			if err := protocol.WritePacket(stream, packet, g.cfg.MaxFrameBytes); err != nil {
				g.logger.Warn("failed to write packet", "error", err)
				return
			}
		}
	}
}

func (g *Gateway) checkOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}

	if slices.Contains(g.cfg.AllowedOrigins, "*") {
		return true
	}

	return slices.Contains(g.cfg.AllowedOrigins, origin)
}

func isExpectedServerStop(err error) bool {
	return errors.Is(err, http.ErrServerClosed) || errors.Is(err, context.Canceled)
}

func wrapServerError(name string, err error) error {
	if err == nil {
		return nil
	}

	return fmt.Errorf("%s: %w", name, err)
}

func certificateHash(certFile string, keyFile string) (string, error) {
	cert, err := tls.LoadX509KeyPair(certFile, keyFile)
	if err != nil {
		return "", err
	}
	if len(cert.Certificate) == 0 {
		return "", errors.New("certificate chain is empty")
	}

	hash := sha256.Sum256(cert.Certificate[0])
	return base64.StdEncoding.EncodeToString(hash[:]), nil
}

func authErrorMessage(err error) string {
	if errors.Is(err, auth.ErrEmptyUsername) {
		return "guest name is required"
	}

	return "guest session could not be created"
}
