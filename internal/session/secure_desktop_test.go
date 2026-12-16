package session

import (
	"math"
	"testing"

	"github.com/wangcontrol/wangcontrol/pkg/protocol"
)

func TestIsSecureDesktopStatus(t *testing.T) {
	winNonSecure := []string{"", "Default", "default", "Session 1 active", "Session 0 (starting worker)", "Headless", "Headless (no display)"}
	for _, s := range winNonSecure {
		if isSecureDesktopStatusForOS("windows", s) {
			t.Fatalf("expected windows %q to be treated as non-secure desktop", s)
		}
	}
	winSecure := []string{"Winlogon", "ScreenSaver", "UAC"}
	for _, s := range winSecure {
		if !isSecureDesktopStatusForOS("windows", s) {
			t.Fatalf("expected windows %q to be treated as secure desktop", s)
		}
	}
	// Linux and macOS desktop statuses must NEVER be misclassified as Windows Secure Desktops!
	nonWinStatuses := []string{
		"X11 :0",
		"X11 :1",
		"Initializing X11",
		"Headless (no X11 display; run setup-headless-desktop.sh)",
		"macOS Desktop",
		"macOS Virtual Display",
		"Winlogon",
	}
	for _, goos := range []string{"linux", "darwin"} {
		for _, s := range nonWinStatuses {
			if isSecureDesktopStatusForOS(goos, s) {
				t.Fatalf("expected %s %q to NEVER be treated as Windows secure desktop", goos, s)
			}
		}
	}
}

func TestResolveFallbackCaptureParams(t *testing.T) {
	disps4K := []protocol.DisplayInfo{{Index: 0, Width: 3840, Height: 2160, RefreshRate: 144, Primary: true}}
	cfg4K120 := protocol.SessionConfig{
		DisplayIndex: 0,
		Scale:        1.0,
		MaxFPS:       120,
		BitrateKbps:  25000,
	}

	// Default desktop preserves full requested parameters
	scale, fps, br := resolveFallbackCaptureParams(cfg4K120, disps4K, false)
	if scale != 1.0 || fps != 120 || br != 25000 {
		t.Fatalf("default desktop mismatch: got scale=%.3f fps=%d br=%d", scale, fps, br)
	}

	// Winlogon Secure Desktop caps 4K GDI fallback to 1920x1080 @ <=24fps, <=6000kbps
	scale, fps, br = resolveFallbackCaptureParams(cfg4K120, disps4K, true)
	if math.Abs(scale-0.5) > 0.001 || fps != 24 || br != 6000 {
		t.Fatalf("4K Winlogon fallback mismatch: got scale=%.3f fps=%d br=%d, want 0.500/24/6000", scale, fps, br)
	}

	// 1080p host on Winlogon keeps 1.0 scale and lower user bitrate untouched
	disps1080 := []protocol.DisplayInfo{{Index: 0, Width: 1920, Height: 1080, RefreshRate: 60, Primary: true}}
	cfgTravel := protocol.SessionConfig{
		DisplayIndex: 0,
		Scale:        1.0,
		MaxFPS:       30,
		BitrateKbps:  1500,
	}
	scale, fps, br = resolveFallbackCaptureParams(cfgTravel, disps1080, true)
	if scale != 1.0 || fps != 24 || br != 1500 {
		t.Fatalf("1080p Winlogon fallback mismatch: got scale=%.3f fps=%d br=%d, want 1.000/24/1500", scale, fps, br)
	}
}
