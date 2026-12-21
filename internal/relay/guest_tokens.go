package relay

import (
	"crypto/subtle"
	"encoding/json"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/wangcontrol/wangcontrol/pkg/config"
)

const (
	guestTokenPrefix   = "gsk_"
	guestDefaultGroup  = "访客协助"
	maxGuestTokens     = 64
	maxGuestTTLHours   = 24 * 365 // 1 year cap
	defaultGuestTTLMin = 24       // 24 hours default when omitted
)

// GuestToken is a write-only, agent-only credential issued by the Relay owner.
// It ONLY permits a single guest agent to register on /ws/agent and answer owner-initiated tunnels;
// it is strictly rejected (HTTP 401) by /api/devices, /ws/client, /api/tunnels, /api/p2p/offer,
// /api/vault, and /api/guest-tokens so guest hosts can NEVER enumerate owner devices or touch Vaults.
type GuestToken struct {
	ID              string `json:"id"`
	Token           string `json:"token"`
	Label           string `json:"label,omitempty"`
	CreatedAt       int64  `json:"created_at"`
	ExpiresAt       int64  `json:"expires_at"` // 0 = never expires (manual revoke)
	BoundDeviceID   string `json:"bound_device_id,omitempty"`
	BoundDeviceName string `json:"bound_device_name,omitempty"`
	LastUsedAt      int64  `json:"last_used_at,omitempty"`
	Online          bool   `json:"online,omitempty"`
}

// SetGuestTokensPath configures on-disk persistence for active guest tokens and loads them.
func (s *Server) SetGuestTokensPath(path string) {
	path = strings.TrimSpace(path)
	if path == "" {
		return
	}
	s.mu.Lock()
	s.guestTokensPath = path
	s.mu.Unlock()

	raw, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var list []*GuestToken
	if err := json.Unmarshal(raw, &list); err != nil {
		log.Printf("[relay:guest] failed to parse persisted guest tokens %s: %v", path, err)
		return
	}
	now := time.Now().Unix()
	loaded := 0
	s.mu.Lock()
	for _, tok := range list {
		if tok == nil || tok.ID == "" || !strings.HasPrefix(tok.Token, guestTokenPrefix) {
			continue
		}
		if tok.ExpiresAt > 0 && now >= tok.ExpiresAt {
			continue
		}
		tok.Online = false
		s.guestTokens[tok.ID] = tok
		loaded++
	}
	s.mu.Unlock()
	if loaded > 0 {
		log.Printf("[relay:guest] loaded %d active guest token(s) from %s", loaded, path)
	}
}

func (s *Server) persistGuestTokensLocked() error {
	if s.guestTokensPath == "" {
		return nil
	}
	list := make([]*GuestToken, 0, len(s.guestTokens))
	for _, tok := range s.guestTokens {
		cp := *tok
		cp.Online = false
		list = append(list, &cp)
	}
	sort.Slice(list, func(i, j int) bool {
		return list[i].CreatedAt > list[j].CreatedAt
	})
	data, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	dir := filepath.Dir(s.guestTokensPath)
	if dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0700); err != nil {
			return err
		}
	}
	tmp := s.guestTokensPath + ".tmp"
	if err := os.WriteFile(tmp, data, 0600); err != nil {
		return err
	}
	return os.Rename(tmp, s.guestTokensPath)
}

// CreateGuestToken issues a new write-only agent guest token.
// ttlHours: >0 sets expiry in hours; 0 means persistent until manually revoked; <0 uses 24h default.
func (s *Server) CreateGuestToken(label string, ttlHours int) (*GuestToken, error) {
	label = strings.TrimSpace(label)
	if len(label) > 64 {
		label = label[:64]
	}
	if ttlHours < 0 {
		ttlHours = defaultGuestTTLMin
	}
	if ttlHours > maxGuestTTLHours {
		ttlHours = maxGuestTTLHours
	}
	now := time.Now().Unix()
	var exp int64
	if ttlHours > 0 {
		exp = now + int64(ttlHours)*3600
	}

	tok := &GuestToken{
		ID:        "gt-" + config.RandomHex(6),
		Token:     guestTokenPrefix + config.RandomHex(16),
		Label:     label,
		CreatedAt: now,
		ExpiresAt: exp,
	}

	s.mu.Lock()
	// Prune expired tokens before enforcing cap
	for id, existing := range s.guestTokens {
		if existing.ExpiresAt > 0 && now >= existing.ExpiresAt {
			delete(s.guestTokens, id)
		}
	}
	if len(s.guestTokens) >= maxGuestTokens {
		// Evict oldest unbound or oldest token if cap exceeded
		var oldestID string
		var oldestTs int64
		for id, existing := range s.guestTokens {
			if oldestID == "" || existing.CreatedAt < oldestTs {
				oldestID = id
				oldestTs = existing.CreatedAt
			}
		}
		if oldestID != "" {
			delete(s.guestTokens, oldestID)
		}
	}
	s.guestTokens[tok.ID] = tok
	_ = s.persistGuestTokensLocked()
	cp := *tok
	s.mu.Unlock()

	log.Printf("[relay:guest] issued guest token id=%s label=%q ttl_hours=%d", cp.ID, cp.Label, ttlHours)
	return &cp, nil
}

// ListGuestTokens returns all non-expired guest tokens enriched with live online state.
func (s *Server) ListGuestTokens() []GuestToken {
	now := time.Now().Unix()
	var expiredChanged bool

	s.mu.Lock()
	out := make([]GuestToken, 0, len(s.guestTokens))
	for id, tok := range s.guestTokens {
		if tok.ExpiresAt > 0 && now >= tok.ExpiresAt {
			delete(s.guestTokens, id)
			expiredChanged = true
			continue
		}
		cp := *tok
		if cp.BoundDeviceID != "" {
			if ag := s.agents[cp.BoundDeviceID]; ag != nil && ag.guestTokenID == cp.ID {
				cp.Online = true
			}
			if dev := s.devices[cp.BoundDeviceID]; dev != nil && dev.Name != "" {
				cp.BoundDeviceName = dev.Name
			}
		}
		out = append(out, cp)
	}
	if expiredChanged {
		_ = s.persistGuestTokensLocked()
	}
	s.mu.Unlock()

	sort.Slice(out, func(i, j int) bool {
		if out[i].Online != out[j].Online {
			return out[i].Online
		}
		return out[i].CreatedAt > out[j].CreatedAt
	})
	return out
}

// RevokeGuestToken invalidates a guest token, immediately disconnects any guest agent using it,
// and removes the guest device record from the relay directory.
func (s *Server) RevokeGuestToken(id string) bool {
	id = strings.TrimSpace(id)
	if id == "" {
		return false
	}

	var toClose []*agentConn
	var removedDevice bool

	s.mu.Lock()
	tok, existed := s.guestTokens[id]
	if existed {
		delete(s.guestTokens, id)
		_ = s.persistGuestTokensLocked()
	}
	for devID, ag := range s.agents {
		if ag.isGuest && ag.guestTokenID == id {
			delete(s.agents, devID)
			toClose = append(toClose, ag)
		}
	}
	for devID, dev := range s.devices {
		if dev.IsGuest && (dev.GuestTokenID == id || (tok != nil && tok.BoundDeviceID == devID)) {
			delete(s.devices, devID)
			removedDevice = true
		}
	}
	s.mu.Unlock()

	for _, ag := range toClose {
		_ = ag.ws.Close()
	}
	if removedDevice || len(toClose) > 0 {
		s.broadcastDevices()
	}
	if existed {
		log.Printf("[relay:guest] revoked guest token id=%s disconnected=%d", id, len(toClose))
	}
	return existed
}

// authenticateAgent validates an incoming /ws/agent register handshake.
// Owner master secret grants full agent access; a valid write-only gsk_ guest token
// grants isolated single-device guest access without any client/vault/list permissions.
func (s *Server) authenticateAgent(secret, deviceID, deviceName string) (ok bool, isGuest bool, tokenID string, label string, errReason string) {
	if s.checkSecret(secret) {
		return true, false, "", "", ""
	}
	if !strings.HasPrefix(secret, guestTokenPrefix) {
		return false, false, "", "", "invalid relay secret"
	}

	now := time.Now().Unix()
	s.mu.Lock()
	defer s.mu.Unlock()

	var matched *GuestToken
	for _, tok := range s.guestTokens {
		if subtle.ConstantTimeCompare([]byte(secret), []byte(tok.Token)) == 1 {
			matched = tok
			break
		}
	}
	if matched == nil {
		return false, false, "", "", "invalid or revoked guest token"
	}
	if matched.ExpiresAt > 0 && now >= matched.ExpiresAt {
		delete(s.guestTokens, matched.ID)
		_ = s.persistGuestTokensLocked()
		return false, false, "", "", "guest token expired"
	}
	// Prevent a guest agent from impersonating or overwriting an existing owner device ID.
	if existing := s.devices[deviceID]; existing != nil && !existing.IsGuest {
		return false, false, "", "", "device id conflict with owner host"
	}
	// Strict 1-token -> 1-device lock so a shared guest token cannot be reused on additional PCs.
	if matched.BoundDeviceID != "" && matched.BoundDeviceID != deviceID {
		return false, false, "", "", "guest token already bound to another device"
	}
	dirty := false
	if matched.BoundDeviceID == "" {
		matched.BoundDeviceID = deviceID
		dirty = true
	}
	if deviceName != "" && matched.BoundDeviceName != deviceName {
		matched.BoundDeviceName = deviceName
		dirty = true
	}
	matched.LastUsedAt = now
	if dirty {
		_ = s.persistGuestTokensLocked()
	}
	return true, true, matched.ID, matched.Label, ""
}

// reapExpiredGuestTokens disconnects guest agents whose time-limited token has expired.
func (s *Server) reapExpiredGuestTokens() {
	now := time.Now().Unix()
	var expiredIDs []string

	s.mu.RLock()
	for id, tok := range s.guestTokens {
		if tok.ExpiresAt > 0 && now >= tok.ExpiresAt {
			expiredIDs = append(expiredIDs, id)
		}
	}
	s.mu.RUnlock()

	for _, id := range expiredIDs {
		s.RevokeGuestToken(id)
	}
}

func (s *Server) handleGuestTokens(w http.ResponseWriter, r *http.Request) {
	// STRICT: Only the owner's master relay_secret may manage guest tokens.
	// Any gsk_ guest token is unconditionally rejected with 401 Unauthorized.
	if !s.checkSecret(s.extractSecret(r)) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	switch r.Method {
	case http.MethodGet:
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":           true,
			"guest_tokens": s.ListGuestTokens(),
		})
	case http.MethodPost:
		var req struct {
			Label    string `json:"label"`
			TTLHours *int   `json:"ttl_hours"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&req); err != nil && err.Error() != "EOF" {
			http.Error(w, "invalid request body", http.StatusBadRequest)
			return
		}
		ttl := defaultGuestTTLMin
		if req.TTLHours != nil {
			ttl = *req.TTLHours
		}
		tok, err := s.CreateGuestToken(req.Label, ttl)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":          true,
			"guest_token": tok,
		})
	case http.MethodDelete:
		id := strings.TrimSpace(r.URL.Query().Get("id"))
		if id == "" {
			var req struct {
				ID string `json:"id"`
			}
			_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req)
			id = strings.TrimSpace(req.ID)
		}
		if id == "" {
			http.Error(w, "missing token id", http.StatusBadRequest)
			return
		}
		revoked := s.RevokeGuestToken(id)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":      true,
			"id":      id,
			"revoked": revoked,
		})
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}
