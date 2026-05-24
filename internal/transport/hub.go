package transport

import (
	"crypto/rand"
	"encoding/hex"
	"log/slog"
	"strings"
	"sync"
	"time"

	"quic-chat/internal/auth"
	chatv1 "quic-chat/internal/protobuf/gen/chat/v1"
)

const protocolVersion = 1

type realtimeHub struct {
	logger *slog.Logger
	auth   auth.GuestAuthenticator

	mu               sync.RWMutex
	clientsByUserID  map[string]*clientSession
	watchersByUserID map[string]map[string]struct{}
}

type clientSession struct {
	session  auth.Session
	send     chan *chatv1.ChatPacket
	done     chan struct{}
	watching map[string]struct{}
	once     sync.Once
}

func newRealtimeHub(logger *slog.Logger) *realtimeHub {
	return &realtimeHub{
		logger:           logger,
		auth:             auth.NewGuestAuthenticator(),
		clientsByUserID:  make(map[string]*clientSession),
		watchersByUserID: make(map[string]map[string]struct{}),
	}
}

func newClientSession(session auth.Session, queueLen int) *clientSession {
	return &clientSession{
		session:  session,
		send:     make(chan *chatv1.ChatPacket, queueLen),
		done:     make(chan struct{}),
		watching: make(map[string]struct{}),
	}
}

func (h *realtimeHub) connect(username string, userID string, avatarURL string, queueLen int) (*clientSession, error) {
	session, err := h.auth.CreateSession(username, userID, avatarURL, time.Now())
	if err != nil {
		return nil, err
	}

	client := newClientSession(session, queueLen)

	h.mu.Lock()
	if existing := h.clientsByUserID[session.UserID]; existing != nil {
		existing.close()
	}
	h.clientsByUserID[session.UserID] = client
	h.mu.Unlock()

	client.enqueue(h.serverHello(client))
	h.notifyWatchers(client, chatv1.PresenceUpdate_STATUS_ONLINE)

	return client, nil
}

func (h *realtimeHub) disconnect(client *clientSession) {
	client.close()

	h.mu.Lock()
	wasCurrent := false
	if current := h.clientsByUserID[client.session.UserID]; current == client {
		delete(h.clientsByUserID, client.session.UserID)
		wasCurrent = true
	}
	for watchedUserID := range client.watching {
		if watchers := h.watchersByUserID[watchedUserID]; watchers != nil {
			delete(watchers, client.session.UserID)
			if len(watchers) == 0 {
				delete(h.watchersByUserID, watchedUserID)
			}
		}
	}
	h.mu.Unlock()

	if wasCurrent {
		h.notifyWatchers(client, chatv1.PresenceUpdate_STATUS_OFFLINE)
	}
}

func (h *realtimeHub) handlePacket(client *clientSession, packet *chatv1.ChatPacket) {
	switch payload := packet.GetPayload().(type) {
	case *chatv1.ChatPacket_PresenceSubscribe:
		h.handlePresenceSubscribe(client, payload.PresenceSubscribe)
	case *chatv1.ChatPacket_DirectMessage:
		h.handleDirectMessage(client, payload.DirectMessage)
	case *chatv1.ChatPacket_TypingIndicator:
		h.handleTypingIndicator(client, payload.TypingIndicator)
	default:
		client.enqueue(h.errorPacket("unsupported_payload", "server does not handle this packet type yet", false))
	}
}

func (h *realtimeHub) handlePresenceSubscribe(client *clientSession, subscription *chatv1.PresenceSubscribe) {
	if subscription == nil {
		return
	}

	userIDs := compactUserIDs(subscription.GetUserIds(), client.session.UserID)

	h.mu.Lock()
	for watchedUserID := range client.watching {
		if watchers := h.watchersByUserID[watchedUserID]; watchers != nil {
			delete(watchers, client.session.UserID)
			if len(watchers) == 0 {
				delete(h.watchersByUserID, watchedUserID)
			}
		}
	}
	client.watching = make(map[string]struct{}, len(userIDs))
	for _, watchedUserID := range userIDs {
		client.watching[watchedUserID] = struct{}{}
		if h.watchersByUserID[watchedUserID] == nil {
			h.watchersByUserID[watchedUserID] = make(map[string]struct{})
		}
		h.watchersByUserID[watchedUserID][client.session.UserID] = struct{}{}
	}

	online := make([]*clientSession, 0, len(userIDs))
	for _, watchedUserID := range userIDs {
		if watched := h.clientsByUserID[watchedUserID]; watched != nil {
			online = append(online, watched)
		}
	}
	h.mu.Unlock()

	for _, watched := range online {
		client.enqueue(h.presencePacket(watched, chatv1.PresenceUpdate_STATUS_ONLINE))
	}
}

func (h *realtimeHub) handleDirectMessage(client *clientSession, message *chatv1.DirectMessage) {
	if message == nil {
		client.enqueue(h.errorPacket("invalid_message", "direct message is missing", false))
		return
	}

	toUserID := strings.TrimSpace(message.GetToUserId())
	body := strings.TrimSpace(message.GetBody())
	mediaData := message.GetMediaData()
	if toUserID == "" {
		client.enqueue(h.errorPacket("recipient_required", "choose a friend before sending a message", false))
		return
	}
	if body == "" && len(mediaData) == 0 {
		return
	}

	out := h.packet(toUserID, &chatv1.ChatPacket_DirectMessage{
		DirectMessage: &chatv1.DirectMessage{
			MessageId:     firstNonEmpty(message.GetMessageId(), mustID("msg")),
			FromUserId:    client.session.UserID,
			FromUsername:  client.session.Username,
			ToUserId:      toUserID,
			Body:          body,
			SentAtUnixMs:  time.Now().UnixMilli(),
			FromAvatarUrl: client.session.AvatarURL,
			MediaData:     append([]byte(nil), mediaData...),
			MediaMimeType: strings.TrimSpace(message.GetMediaMimeType()),
			MediaFileName: strings.TrimSpace(message.GetMediaFileName()),
		},
	})

	recipient := h.clientByUserID(toUserID)
	if recipient == nil {
		client.enqueue(h.deliveryAck(out.GetDirectMessage().GetMessageId(), toUserID, chatv1.DeliveryAck_STATUS_OFFLINE, "friend is offline"))
		return
	}

	if !recipient.enqueue(out) {
		h.logger.Warn("dropping direct message for slow recipient", "to_user_id", toUserID)
		client.enqueue(h.deliveryAck(out.GetDirectMessage().GetMessageId(), toUserID, chatv1.DeliveryAck_STATUS_FAILED, "recipient queue is full"))
		return
	}

	client.enqueue(out)
	client.enqueue(h.deliveryAck(out.GetDirectMessage().GetMessageId(), toUserID, chatv1.DeliveryAck_STATUS_DELIVERED, "delivered"))
}

func (h *realtimeHub) handleTypingIndicator(client *clientSession, typing *chatv1.TypingIndicator) {
	if typing == nil {
		return
	}

	toUserID := strings.TrimSpace(typing.GetToUserId())
	if toUserID == "" {
		return
	}

	recipient := h.clientByUserID(toUserID)
	if recipient == nil {
		return
	}

	recipient.enqueue(h.packet(toUserID, &chatv1.ChatPacket_TypingIndicator{
		TypingIndicator: &chatv1.TypingIndicator{
			UserId:       client.session.UserID,
			Username:     client.session.Username,
			ToUserId:     toUserID,
			IsTyping:     typing.GetIsTyping(),
			SentAtUnixMs: time.Now().UnixMilli(),
			AvatarUrl:    client.session.AvatarURL,
		},
	}))
}

func (h *realtimeHub) notifyWatchers(client *clientSession, status chatv1.PresenceUpdate_Status) {
	h.mu.RLock()
	watcherIDs := make([]string, 0, len(h.watchersByUserID[client.session.UserID]))
	for watcherID := range h.watchersByUserID[client.session.UserID] {
		watcherIDs = append(watcherIDs, watcherID)
	}
	watchers := make([]*clientSession, 0, len(watcherIDs))
	for _, watcherID := range watcherIDs {
		if watcher := h.clientsByUserID[watcherID]; watcher != nil {
			watchers = append(watchers, watcher)
		}
	}
	h.mu.RUnlock()

	packet := h.presencePacket(client, status)
	for _, watcher := range watchers {
		if ok := watcher.enqueue(packet); !ok {
			h.logger.Warn("dropping presence packet for slow watcher", "watcher_user_id", watcher.session.UserID)
		}
	}
}

func (h *realtimeHub) clientByUserID(userID string) *clientSession {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.clientsByUserID[userID]
}

func (h *realtimeHub) serverHello(client *clientSession) *chatv1.ChatPacket {
	return h.packet("", &chatv1.ChatPacket_ServerHello{
		ServerHello: &chatv1.ServerHello{
			SessionId:       client.session.SessionID,
			UserId:          client.session.UserID,
			ProtocolVersion: protocolVersion,
			Username:        client.session.Username,
			AvatarUrl:       client.session.AvatarURL,
		},
	})
}

func (h *realtimeHub) presencePacket(client *clientSession, status chatv1.PresenceUpdate_Status) *chatv1.ChatPacket {
	return h.packet(client.session.UserID, &chatv1.ChatPacket_PresenceUpdate{
		PresenceUpdate: &chatv1.PresenceUpdate{
			UserId:          client.session.UserID,
			Username:        client.session.Username,
			Status:          status,
			UpdatedAtUnixMs: time.Now().UnixMilli(),
			AvatarUrl:       client.session.AvatarURL,
		},
	})
}

func (h *realtimeHub) deliveryAck(messageID string, toUserID string, status chatv1.DeliveryAck_Status, detail string) *chatv1.ChatPacket {
	return h.packet(toUserID, &chatv1.ChatPacket_DeliveryAck{
		DeliveryAck: &chatv1.DeliveryAck{
			MessageId: messageID,
			ToUserId:  toUserID,
			Status:    status,
			Detail:    detail,
		},
	})
}

func (h *realtimeHub) packet(peerUserID string, payload any) *chatv1.ChatPacket {
	packet := &chatv1.ChatPacket{
		PacketId:        mustID("pkt"),
		ProtocolVersion: protocolVersion,
		SentAtUnixMs:    time.Now().UnixMilli(),
		PeerUserId:      peerUserID,
	}

	switch typed := payload.(type) {
	case *chatv1.ChatPacket_ServerHello:
		packet.Payload = typed
	case *chatv1.ChatPacket_Error:
		packet.Payload = typed
	case *chatv1.ChatPacket_PresenceSubscribe:
		packet.Payload = typed
	case *chatv1.ChatPacket_DirectMessage:
		packet.Payload = typed
	case *chatv1.ChatPacket_DeliveryAck:
		packet.Payload = typed
	case *chatv1.ChatPacket_PresenceUpdate:
		packet.Payload = typed
	case *chatv1.ChatPacket_TypingIndicator:
		packet.Payload = typed
	default:
		panic("unsupported chat packet payload")
	}

	return packet
}

func (h *realtimeHub) errorPacket(code string, message string, retryable bool) *chatv1.ChatPacket {
	return h.packet("", &chatv1.ChatPacket_Error{
		Error: &chatv1.Error{
			Code:      code,
			Message:   message,
			Retryable: retryable,
		},
	})
}

func (c *clientSession) enqueue(packet *chatv1.ChatPacket) bool {
	select {
	case <-c.done:
		return false
	case c.send <- packet:
		return true
	default:
		return false
	}
}

func (c *clientSession) close() {
	c.once.Do(func() {
		close(c.done)
	})
}

func compactUserIDs(userIDs []string, ownUserID string) []string {
	seen := make(map[string]struct{}, len(userIDs))
	result := make([]string, 0, len(userIDs))
	for _, userID := range userIDs {
		clean := strings.TrimSpace(userID)
		if clean == "" || clean == ownUserID {
			continue
		}
		if _, ok := seen[clean]; ok {
			continue
		}
		seen[clean] = struct{}{}
		result = append(result, clean)
	}
	return result
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}

	return ""
}

func mustID(prefix string) string {
	id, err := randomID(prefix)
	if err != nil {
		panic(err)
	}
	return id
}

func randomID(prefix string) (string, error) {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}

	return prefix + "_" + hex.EncodeToString(raw[:]), nil
}
