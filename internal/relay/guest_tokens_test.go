package relay

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/wangcontrol/wangcontrol/pkg/protocol"
)

func TestGuestTokensZeroLeakIsolation(t *testing.T) {
	const ownerSecret = "owner-master-secret-999"
	srv := NewServer(ownerSecret)
	storePath := filepath.Join(t.TempDir(), "guest-tokens.json")
	srv.SetGuestTokensPath(storePath)

	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	wsBase := "ws" + strings.TrimPrefix(ts.URL, "http")

	// 1. Owner registers an own device first
	ownerWS, _, err := websocket.DefaultDialer.Dial(wsBase+"/ws/agent", nil)
	if err != nil {
		t.Fatalf("dial owner agent: %v", err)
	}
	defer ownerWS.Close()
	if err := ownerWS.WriteJSON(protocol.RelayEnvelope{
		Type:        "register",
		RelaySecret: ownerSecret,
		Device: &protocol.DeviceInfo{
			ID:     "owner-pc-1",
			Name:   "My-Private-PC",
			Group:  "Home LAN",
			OS:     "windows",
			LANIPs: []string{"192.168.8.11"},
		},
	}); err != nil {
		t.Fatalf("owner register write: %v", err)
	}
	var regResp protocol.RelayEnvelope
	if err := ownerWS.ReadJSON(&regResp); err != nil || regResp.Type != "registered" {
		t.Fatalf("owner register failed: err=%v resp=%+v", err, regResp)
	}

	// 2. Owner creates a write-only guest token
	createReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/guest-tokens", bytes.NewBufferString(`{"label":"教育网-朋友Win","ttl_hours":12}`))
	createReq.Header.Set("Authorization", "Bearer "+ownerSecret)
	createResp, err := http.DefaultClient.Do(createReq)
	if err != nil {
		t.Fatalf("create guest token request: %v", err)
	}
	defer createResp.Body.Close()
	if createResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 creating guest token, got %d", createResp.StatusCode)
	}
	var created struct {
		OK         bool       `json:"ok"`
		GuestToken GuestToken `json:"guest_token"`
	}
	if err := json.NewDecoder(createResp.Body).Decode(&created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	if !created.OK || !strings.HasPrefix(created.GuestToken.Token, "gsk_") || created.GuestToken.ID == "" {
		t.Fatalf("unexpected guest token response: %+v", created)
	}
	gToken := created.GuestToken.Token

	// 3. CRITICAL SECURITY CHECK: Guest token MUST be strictly rejected (401) by EVERY owner HTTP/WS endpoint!
	for _, tc := range []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodGet, "/api/devices", ""},
		{http.MethodDelete, "/api/devices?id=owner-pc-1", ""},
		{http.MethodGet, "/api/vault", ""},
		{http.MethodPut, "/api/vault", `{"vault":{"format":"wangcontrol-vault-v1","rev":1}}`},
		{http.MethodGet, "/api/guest-tokens", ""},
		{http.MethodPost, "/api/guest-tokens", `{"label":"evil"}`},
		{http.MethodDelete, "/api/guest-tokens?id=" + created.GuestToken.ID, ""},
		{http.MethodPost, "/api/tunnels", `{"device_id":"owner-pc-1"}`},
		{http.MethodPost, "/api/p2p/offer", `{"device_id":"owner-pc-1","sdp":"v=0"}`},
	} {
		req, _ := http.NewRequest(tc.method, ts.URL+tc.path, strings.NewReader(tc.body))
		req.Header.Set("Authorization", "Bearer "+gToken)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s request failed: %v", tc.method, tc.path, err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusUnauthorized {
			t.Fatalf("SECURITY BREACH: guest token was not 401 on %s %s (got %d)", tc.method, tc.path, resp.StatusCode)
		}
	}
	if _, resp, err := websocket.DefaultDialer.Dial(wsBase+"/ws/client?secret="+gToken, nil); err == nil || (resp != nil && resp.StatusCode != http.StatusUnauthorized) {
		t.Fatalf("SECURITY BREACH: guest token allowed on /ws/client (err=%v resp=%v)", err, resp)
	}

	// 4. Guest trying to spoof owner device ID must be rejected!
	spoofWS, _, err := websocket.DefaultDialer.Dial(wsBase+"/ws/agent", nil)
	if err != nil {
		t.Fatalf("dial spoof ws: %v", err)
	}
	_ = spoofWS.WriteJSON(protocol.RelayEnvelope{
		Type:        "register",
		RelaySecret: gToken,
		Device:      &protocol.DeviceInfo{ID: "owner-pc-1", Name: "Spoof"},
	})
	var spoofResp protocol.RelayEnvelope
	_ = spoofWS.ReadJSON(&spoofResp)
	spoofWS.Close()
	if spoofResp.Type != "error" {
		t.Fatalf("expected owner ID spoof to be rejected, got %+v", spoofResp)
	}

	// 5. Legitimate guest Windows agent registers using gsk_ token (even trying to spoof group/is_relay_host)
	guestWS, _, err := websocket.DefaultDialer.Dial(wsBase+"/ws/agent", nil)
	if err != nil {
		t.Fatalf("dial guest agent: %v", err)
	}
	defer guestWS.Close()
	if err := guestWS.WriteJSON(protocol.RelayEnvelope{
		Type:        "register",
		RelaySecret: gToken,
		Device: &protocol.DeviceInfo{
			ID:          "edu-win-1",
			Name:        "Friend-Edu-Win11",
			Group:       "Home LAN",
			OS:          "windows",
			IsRelayHost: true,
		},
	}); err != nil {
		t.Fatalf("guest register write: %v", err)
	}
	var guestReg protocol.RelayEnvelope
	if err := guestWS.ReadJSON(&guestReg); err != nil || guestReg.Type != "registered" {
		t.Fatalf("guest register failed: err=%v resp=%+v", err, guestReg)
	}

	// Verify heartbeat preserves IsGuest=true, Group=访客协助, IsRelayHost=false
	_ = guestWS.WriteJSON(protocol.RelayEnvelope{
		Type: "heartbeat",
		Device: &protocol.DeviceInfo{
			ID:          "edu-win-1",
			Name:        "Friend-Edu-Win11",
			Group:       "Home LAN",
			OS:          "windows",
			IsRelayHost: true,
		},
	})
	time.Sleep(50 * time.Millisecond)

	// Verify owner sees guest device properly isolated
	listReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/devices", nil)
	listReq.Header.Set("Authorization", "Bearer "+ownerSecret)
	listResp, err := http.DefaultClient.Do(listReq)
	if err != nil {
		t.Fatalf("list devices: %v", err)
	}
	var devList struct {
		Devices []protocol.DeviceInfo `json:"devices"`
	}
	_ = json.NewDecoder(listResp.Body).Decode(&devList)
	listResp.Body.Close()
	var foundGuest *protocol.DeviceInfo
	for i := range devList.Devices {
		if devList.Devices[i].ID == "edu-win-1" {
			foundGuest = &devList.Devices[i]
		}
	}
	if foundGuest == nil {
		t.Fatalf("guest device missing from owner device list: %+v", devList.Devices)
	}
	if !foundGuest.IsGuest || foundGuest.IsRelayHost || foundGuest.Group != guestDefaultGroup || foundGuest.GuestTokenID != created.GuestToken.ID {
		t.Fatalf("guest device flags not enforced: %+v", foundGuest)
	}

	// 6. Second machine attempting to reuse the same guest token MUST be rejected!
	secondWS, _, err := websocket.DefaultDialer.Dial(wsBase+"/ws/agent", nil)
	if err != nil {
		t.Fatalf("dial second guest ws: %v", err)
	}
	_ = secondWS.WriteJSON(protocol.RelayEnvelope{
		Type:        "register",
		RelaySecret: gToken,
		Device:      &protocol.DeviceInfo{ID: "edu-win-2", Name: "Second-PC"},
	})
	var secondResp protocol.RelayEnvelope
	_ = secondWS.ReadJSON(&secondResp)
	secondWS.Close()
	if secondResp.Type != "error" || !strings.Contains(secondResp.Error, "bound") {
		t.Fatalf("expected second guest device to be blocked by 1-device binding, got %+v", secondResp)
	}

	// 7. Persistence reload preserves the active bound token
	srv2 := NewServer(ownerSecret)
	srv2.SetGuestTokensPath(storePath)
	reloaded := srv2.ListGuestTokens()
	if len(reloaded) != 1 || reloaded[0].Token != gToken || reloaded[0].BoundDeviceID != "edu-win-1" {
		t.Fatalf("persisted guest tokens reload mismatch: %+v", reloaded)
	}

	// 8. Owner revokes guest token -> immediately kicks active guest WS and removes device
	delReq, _ := http.NewRequest(http.MethodDelete, ts.URL+"/api/guest-tokens?id="+created.GuestToken.ID, nil)
	delReq.Header.Set("Authorization", "Bearer "+ownerSecret)
	delResp, err := http.DefaultClient.Do(delReq)
	if err != nil || delResp.StatusCode != http.StatusOK {
		t.Fatalf("revoke guest token failed: err=%v resp=%v", err, delResp)
	}
	delResp.Body.Close()

	_ = guestWS.SetReadDeadline(time.Now().Add(1 * time.Second))
	if _, _, err := guestWS.ReadMessage(); err == nil {
		t.Fatalf("expected active guest WebSocket to be kicked immediately on revoke")
	}
	for _, d := range srv.snapshotDevices() {
		if d.ID == "edu-win-1" {
			t.Fatalf("expected revoked guest device to be purged from directory")
		}
	}
}
