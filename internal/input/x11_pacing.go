package input

import "time"

const (
	x11ActiveSessionProbeInterval   = 15 * time.Second
	x11FallbackSessionProbeInterval = 3 * time.Second
	xtestMoveHealthCheckInterval    = 5 * time.Second
)

// desktopEnvProbeInterval returns how often Linux input injection should re-scan /proc for
// desktop session changes. Once attached to a logged-in X11 user session (UID >= 1000),
// stretching the scan interval to 15s avoids periodic filesystem stalls during 60Hz mouse
// motion while still keeping rapid 3s detection on GDM/LightDM greeters or disconnected states.
func desktopEnvProbeInterval(x11Ready bool, waylandMode bool, desktopUID uint32) time.Duration {
	if x11Ready && !waylandMode && desktopUID >= 1000 {
		return x11ActiveSessionProbeInterval
	}
	return x11FallbackSessionProbeInterval
}

// shouldSyncCheckXTestMove reports whether a mouse_move should perform a checked X11 round-trip
// instead of fire-and-forget async XTestFakeInput. Checking once every 5s detects Xorg restarts
// while keeping >99.5% of 60Hz cursor moves completely free of synchronous GetInputFocus stalls.
func shouldSyncCheckXTestMove(lastCheck, now time.Time) bool {
	if lastCheck.IsZero() {
		return true
	}
	return now.Sub(lastCheck) >= xtestMoveHealthCheckInterval
}
