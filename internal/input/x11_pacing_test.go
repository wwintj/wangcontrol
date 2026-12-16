package input

import (
	"testing"
	"time"
)

func TestDesktopEnvProbeInterval(t *testing.T) {
	if got := desktopEnvProbeInterval(true, false, 1000); got != 15*time.Second {
		t.Fatalf("active user X11 session probe interval = %v, want 15s", got)
	}
	if got := desktopEnvProbeInterval(true, false, 120); got != 3*time.Second {
		t.Fatalf("GDM greeter session probe interval = %v, want 3s", got)
	}
	if got := desktopEnvProbeInterval(false, false, 1000); got != 3*time.Second {
		t.Fatalf("disconnected X11 probe interval = %v, want 3s", got)
	}
	if got := desktopEnvProbeInterval(true, true, 1000); got != 3*time.Second {
		t.Fatalf("wayland session probe interval = %v, want 3s", got)
	}
}

func TestShouldSyncCheckXTestMove(t *testing.T) {
	base := time.Date(2026, 12, 16, 16, 0, 0, 0, time.UTC)
	if !shouldSyncCheckXTestMove(time.Time{}, base) {
		t.Fatalf("zero lastCheck must force initial sync check")
	}
	if shouldSyncCheckXTestMove(base, base.Add(16*time.Millisecond)) {
		t.Fatalf("16ms after check must use async XTestFakeInput")
	}
	if shouldSyncCheckXTestMove(base, base.Add(4999*time.Millisecond)) {
		t.Fatalf("4.999s after check must still use async XTestFakeInput")
	}
	if !shouldSyncCheckXTestMove(base, base.Add(5*time.Second)) {
		t.Fatalf("5s after check must run periodic sync health check")
	}
}
