package auth

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"strings"
	"time"
)

const (
	sessionIDBytes = 16
	userIDBytes    = 16
)

var ErrEmptyUsername = errors.New("username is required")

type Session struct {
	SessionID string
	UserID    string
	Username  string
	AvatarURL string
	CreatedAt time.Time
}

type GuestAuthenticator struct{}

func NewGuestAuthenticator() GuestAuthenticator {
	return GuestAuthenticator{}
}

func (GuestAuthenticator) CreateSession(username string, userID string, avatarURL string, now time.Time) (Session, error) {
	normalized := strings.TrimSpace(username)
	if normalized == "" {
		return Session{}, ErrEmptyUsername
	}

	sessionID, err := randomID("sess")
	if err != nil {
		return Session{}, err
	}

	normalizedUserID := strings.TrimSpace(userID)
	if normalizedUserID == "" {
		generatedUserID, err := randomID("user")
		if err != nil {
			return Session{}, err
		}
		normalizedUserID = generatedUserID
	}

	return Session{
		SessionID: sessionID,
		UserID:    normalizedUserID,
		Username:  normalized,
		AvatarURL: strings.TrimSpace(avatarURL),
		CreatedAt: now,
	}, nil
}

func randomID(prefix string) (string, error) {
	var raw [sessionIDBytes]byte
	if prefix == "user" {
		raw = [userIDBytes]byte{}
	}

	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}

	return prefix + "_" + hex.EncodeToString(raw[:]), nil
}
