package sysinfo

import (
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// NetworkProfile describes the automatically detected reachability of a host.
// Kind values:
//   - "public_v4": host NIC directly holds a routable public IPv4 (no relay required)
//   - "public_v6": host NIC holds a global unicast public IPv6, but IPv4 is behind NAT (direct via IPv6 if controller also has IPv6; otherwise relay)
//   - "cgnat":     host NIC holds a 100.64.0.0/10 carrier/campus NAT IPv4 and no public IPv6 (needs relay or P2P)
//   - "nat":       host NIC holds private RFC1918 IPv4 only with internet egress (needs relay or P2P)
//   - "lan_only":  no public IP and no external egress reachable (LAN direct or relay once online)
type NetworkProfile struct {
	Kind       string `json:"kind"`
	LocalIPv4  string `json:"local_ipv4,omitempty"`
	PublicIPv4 string `json:"public_ipv4,omitempty"`
	PublicIPv6 string `json:"public_ipv6,omitempty"`
	Summary    string `json:"summary,omitempty"`
	NeedsRelay bool   `json:"needs_relay"`
}

// IsCGNATIPv4 reports whether ip falls inside RFC 6598 Shared Address Space (100.64.0.0/10),
// commonly used by Chinese campus networks (CERNET) and ISP carrier-grade NAT.
func IsCGNATIPv4(ip net.IP) bool {
	ip4 := ip.To4()
	return ip4 != nil && ip4[0] == 100 && ip4[1] >= 64 && ip4[1] <= 127
}

// IsPublicRoutableIPv4 reports whether raw is a globally routable public IPv4 address.
func IsPublicRoutableIPv4(raw string) bool {
	ip := net.ParseIP(strings.TrimSpace(raw))
	if ip == nil {
		return false
	}
	ip4 := ip.To4()
	if ip4 == nil {
		return false
	}
	if ip4.IsLoopback() || ip4.IsPrivate() || ip4.IsLinkLocalUnicast() || ip4.IsLinkLocalMulticast() || ip4.IsMulticast() || ip4.IsUnspecified() {
		return false
	}
	if IsCGNATIPv4(ip4) {
		return false
	}
	// Exclude RFC 2544 / proxy TUN fake-IP range 198.18.0.0/15 and TEST-NETs
	if ip4[0] == 198 && (ip4[1] == 18 || ip4[1] == 19) {
		return false
	}
	if ip4[0] == 0 || ip4[0] >= 240 {
		return false
	}
	return true
}

// ClassifyNetworkProfile derives a host's NetworkProfile purely from local interface IPs and optional egress IPv4.
func ClassifyNetworkProfile(localV4s, localV6s []string, egressV4 string) NetworkProfile {
	egressV4 = strings.TrimSpace(egressV4)
	if !IsPublicRoutableIPv4(egressV4) {
		egressV4 = ""
	}

	var firstLocalV4 string
	var directPubV4 string
	var hasCGNAT bool
	for _, s := range localV4s {
		t := strings.TrimSpace(s)
		if t == "" {
			continue
		}
		if firstLocalV4 == "" {
			firstLocalV4 = t
		}
		ip := net.ParseIP(t)
		if ip == nil {
			continue
		}
		if IsPublicRoutableIPv4(t) && directPubV4 == "" {
			directPubV4 = t
		}
		if IsCGNATIPv4(ip) {
			hasCGNAT = true
		}
	}

	var firstPubV6 string
	for _, s := range localV6s {
		t := strings.TrimSpace(s)
		if t != "" {
			firstPubV6 = t
			break
		}
	}

	if directPubV4 != "" {
		summary := fmt.Sprintf("公网 IPv4 可直连（%s，免中转）", directPubV4)
		if firstPubV6 != "" {
			summary = fmt.Sprintf("公网 IPv4 + IPv6 双栈可直连（%s）", directPubV4)
		}
		return NetworkProfile{
			Kind:       "public_v4",
			LocalIPv4:  firstLocalV4,
			PublicIPv4: directPubV4,
			PublicIPv6: firstPubV6,
			Summary:    summary,
			NeedsRelay: false,
		}
	}

	if firstPubV6 != "" {
		return NetworkProfile{
			Kind:       "public_v6",
			LocalIPv4:  firstLocalV4,
			PublicIPv4: egressV4,
			PublicIPv6: firstPubV6,
			Summary:    "公网 IPv6 可直连（无公网 IPv4，控端无 IPv6 时需填访客中转）",
			NeedsRelay: false,
		}
	}

	if hasCGNAT {
		return NetworkProfile{
			Kind:       "cgnat",
			LocalIPv4:  firstLocalV4,
			PublicIPv4: egressV4,
			Summary:    "校园网 / 运营商 CGNAT 内网（无公网 IP，远程请填访客中转）",
			NeedsRelay: true,
		}
	}

	if egressV4 != "" {
		return NetworkProfile{
			Kind:       "nat",
			LocalIPv4:  firstLocalV4,
			PublicIPv4: egressV4,
			Summary:    "内网 NAT 环境（无公网 IP，远程请填访客中转）",
			NeedsRelay: true,
		}
	}

	return NetworkProfile{
		Kind:       "lan_only",
		LocalIPv4:  firstLocalV4,
		Summary:    "仅局域网 / 内网环境（未检测到公网 IP）",
		NeedsRelay: true,
	}
}

// ProbeEgressIPv4 queries lightweight public IP echo endpoints (China-friendly + global fallback)
// to determine whether internet egress is available and whether NAT is present.
func ProbeEgressIPv4(timeout time.Duration) string {
	if timeout <= 0 {
		timeout = 2500 * time.Millisecond
	}
	client := &http.Client{
		Timeout: timeout,
		Transport: &http.Transport{
			DisableKeepAlives: true,
		},
	}
	endpoints := []string{
		"https://4.ipw.cn",
		"https://api.ipify.org",
		"http://ip.3322.net",
		"https://icanhazip.com",
	}
	for _, u := range endpoints {
		req, err := http.NewRequest(http.MethodGet, u, nil)
		if err != nil {
			continue
		}
		req.Header.Set("User-Agent", "curl/8.0")
		resp, err := client.Do(req)
		if err != nil {
			continue
		}
		body, err := io.ReadAll(io.LimitReader(resp.Body, 128))
		_ = resp.Body.Close()
		if err != nil || resp.StatusCode != http.StatusOK {
			continue
		}
		cand := strings.TrimSpace(string(body))
		if IsPublicRoutableIPv4(cand) {
			return cand
		}
	}
	return ""
}

// DetectNetworkProfile runs a live local interface + egress IPv4 probe and returns the host's NetworkProfile.
func DetectNetworkProfile(timeout time.Duration) NetworkProfile {
	v4s := LocalIPv4s()
	v6s := LocalIPv6s()
	// Fast path: if a public IPv4 is directly bound on a local NIC, skip external HTTP probe!
	var egress string
	hasDirectV4 := false
	for _, s := range v4s {
		if IsPublicRoutableIPv4(s) {
			hasDirectV4 = true
			break
		}
	}
	if !hasDirectV4 {
		egress = ProbeEgressIPv4(timeout)
	}
	return ClassifyNetworkProfile(v4s, v6s, egress)
}

var (
	cachedNetProfMu   sync.Mutex
	cachedNetProf     NetworkProfile
	cachedNetProfAt   time.Time
	cachedNetProbing  bool
)

// CachedNetworkProfile returns an immediately available NetworkProfile (never blocking heartbeats/health),
// refreshing the egress probe asynchronously in the background every 5 minutes.
func CachedNetworkProfile() NetworkProfile {
	v4s := LocalIPv4s()
	v6s := LocalIPv6s()

	cachedNetProfMu.Lock()
	egress := cachedNetProf.PublicIPv4
	stale := cachedNetProfAt.IsZero() || time.Since(cachedNetProfAt) > 5*time.Minute
	shouldStart := stale && !cachedNetProbing
	if shouldStart {
		cachedNetProbing = true
	}
	cachedNetProfMu.Unlock()

	if shouldStart {
		go func() {
			p := DetectNetworkProfile(2500 * time.Millisecond)
			cachedNetProfMu.Lock()
			cachedNetProf = p
			cachedNetProfAt = time.Now()
			cachedNetProbing = false
			cachedNetProfMu.Unlock()
		}()
	}

	return ClassifyNetworkProfile(v4s, v6s, egress)
}
