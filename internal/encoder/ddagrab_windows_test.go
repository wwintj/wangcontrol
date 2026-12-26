//go:build windows

package encoder

import (
	"strings"
	"testing"
)

func TestBuildDirectVideoArgsAMDAndNVIDIA(t *testing.T) {
	join := func(s []string) string { return strings.Join(s, " ") }

	// 1. AMD RDNA/RDNA4 (h264_amf) with vsrc_amf+vpp_amf: Wi-Fi-safe 2s GOP + tight VBV + speed quality
	amdH264 := buildDirectVideoArgs(DirectVideoOptions{
		AdapterIdx:       0,
		OutputIdx:        0,
		SrcWidth:         1920,
		SrcHeight:        1200,
		MonitorRefreshHz: 60,
		FPS:              60,
		BitrateKbps:      15000,
	}, "h264_amf", false, true)
	if !amdH264.UsesAMFCapture {
		t.Fatalf("expected AMD h264_amf with vsrc_amf to set UsesAMFCapture=true")
	}
	cmd := join(amdH264.Args)
	for _, want := range []string{
		"-init_hw_device amf=amf",
		"-filter_hw_device amf",
		"vsrc_amf=monitor_index=0:framerate=60:capture_mode=keep_framerate,vpp_amf=format=nv12",
		"-c:v h264_amf",
		"-g 120",
		"-b:v 15000k",
		"-maxrate 16500k",
		"-bufsize 3750k",
		"-profile:v high",
		"-quality speed",
		"-level:v 5.1",
		"-header_spacing 120",
		"-force_key_frames expr:gte(t,n_forced*2+2)",
		"-max_au_size 1050000",
		"-frame_skipping 0",
		"-filler_data 0",
		"-preanalysis 0",
		"-forced_idr 1",
		"-async_depth 1",
		"-f h264 pipe:1",
	} {
		if !strings.Contains(cmd, want) {
			t.Fatalf("AMD h264_amf args missing %q:\n%s", want, cmd)
		}
	}

	// 2. AMD RDNA4 4K@120Hz HEVC (gaming-120 over Wi-Fi): strict 200KB IDR cap, 4500k VBV, 1.1x maxrate, 2s GOP, speed quality
	amd4k120 := buildDirectVideoArgs(DirectVideoOptions{
		OutputIdx:        0,
		SrcWidth:         3840,
		SrcHeight:        2160,
		MonitorRefreshHz: 144,
		FPS:              120,
		BitrateKbps:      25000,
		PreferHEVC:       true,
	}, "hevc_amf", true, true)
	amf120Cmd := join(amd4k120.Args)
	for _, want := range []string{
		"vsrc_amf=monitor_index=0:framerate=120:capture_mode=keep_framerate,vpp_amf=format=nv12",
		"-c:v hevc_amf",
		"-g 240",
		"-b:v 25000k",
		"-maxrate 27500k",
		"-bufsize 4500k",
		"-profile:v main",
		"-quality speed",
		"-force_key_frames expr:gte(t,n_forced*2+2)",
		"-max_au_size 1600000",
		"-skip_frame 0",
		"-filler_data 0",
		"-forced_idr 1",
		"-f hevc pipe:1",
	} {
		if !strings.Contains(amf120Cmd, want) {
			t.Fatalf("AMD hevc_amf 4K120 args missing %q:\n%s", want, amf120Cmd)
		}
	}

	// 2b. AMD scaled resolution uses vpp_amf hardware GPU scaling (zero CPU readback!)
	amdScaled := buildDirectVideoArgs(DirectVideoOptions{
		OutputIdx:   1,
		SrcWidth:    3840,
		SrcHeight:   2160,
		DstWidth:    1920,
		DstHeight:   1080,
		FPS:         60,
		BitrateKbps: 10000,
	}, "hevc_amf", true, true)
	scaledCmd := join(amdScaled.Args)
	for _, want := range []string{
		"vsrc_amf=monitor_index=1:framerate=60:capture_mode=keep_framerate,vpp_amf=w=1920:h=1080:format=nv12",
		"-c:v hevc_amf",
		"-profile:v main",
		"-quality speed",
		"-force_key_frames expr:gte(t,n_forced*2+2)",
		"-max_au_size 700000",
		"-skip_frame 0",
		"-filler_data 0",
		"-forced_idr 1",
		"-f hevc pipe:1",
	} {
		if !strings.Contains(scaledCmd, want) {
			t.Fatalf("AMD hevc_amf scaled args missing %q:\n%s", want, scaledCmd)
		}
	}
	if strings.Contains(scaledCmd, "-bf 0") || strings.Contains(scaledCmd, "-header_insertion_mode") {
		t.Fatalf("AMD hevc_amf must omit -bf and -header_insertion_mode (causes AMF error 5):\n%s", scaledCmd)
	}

	// 3. AMD fallback without vsrc_amf (or DisableAMFCapture=true) MUST convert to nv12 (never raw D3D11 BGRA!)
	amdFallback := buildDirectVideoArgs(DirectVideoOptions{
		AdapterIdx:        0,
		OutputIdx:         0,
		SrcWidth:          1920,
		SrcHeight:         1200,
		FPS:               60,
		BitrateKbps:       15000,
		DisableAMFCapture: true,
	}, "h264_amf", false, true)
	if amdFallback.UsesAMFCapture {
		t.Fatalf("expected DisableAMFCapture=true to set UsesAMFCapture=false")
	}
	fbCmd := join(amdFallback.Args)
	if !strings.Contains(fbCmd, "-init_hw_device d3d11va=d3d:0") ||
		!strings.Contains(fbCmd, "hwdownload,format=bgra,format=nv12") {
		t.Fatalf("AMD fallback must use ddagrab->hwdownload->nv12 to avoid AMF error 18:\n%s", fbCmd)
	}

	// 4. NVIDIA NVENC native stays on pure D3D11 ddagrab zero-copy with sharp-text VBR + Spatial AQ + 3s GOP
	nvNative := buildDirectVideoArgs(DirectVideoOptions{
		AdapterIdx:       0,
		OutputIdx:        0,
		SrcWidth:         3840,
		SrcHeight:        2160,
		MonitorRefreshHz: 60,
		FPS:              60,
		BitrateKbps:      22000,
	}, "h264_nvenc", false, true)
	if nvNative.UsesAMFCapture {
		t.Fatalf("NVIDIA must not use vsrc_amf")
	}
	nvCmd := join(nvNative.Args)
	if strings.Contains(nvCmd, "hwdownload") || !strings.Contains(nvCmd, "-init_hw_device d3d11va=d3d:0") {
		t.Fatalf("NVIDIA native should remain pure D3D11 zero-copy:\n%s", nvCmd)
	}
	for _, want := range []string{
		"-g 180",
		"-b:v 22000k",
		"-maxrate 30800k",
		"-bufsize 10000k",
		"-preset p3",
		"-tune ll",
		"-rc vbr",
		"-spatial-aq 1",
		"-aq-strength 8",
		"-rc-lookahead 0",
		"-no-scenecut 1",
		"-qmin 14 -qmax 30",
	} {
		if !strings.Contains(nvCmd, want) {
			t.Fatalf("NVIDIA h264_nvenc args missing %q:\n%s", want, nvCmd)
		}
	}

	// 5. Low-bitrate / Relay NVENC stream uses NV12 scaling, compact 0.33s VBV, 1.1x maxrate, 2s GOP, and no qmax clamp
	nvRelay := buildDirectVideoArgs(DirectVideoOptions{
		SrcWidth:    3840,
		SrcHeight:   2160,
		DstWidth:    1728,
		DstHeight:   972,
		FPS:         30,
		BitrateKbps: 1200,
		TightPacing: true,
	}, "h264_nvenc", false, true)
	nvRelayCmd := join(nvRelay.Args)
	if strings.Contains(nvRelayCmd, "-qmax") {
		t.Fatalf("low-bitrate NVENC relay stream should not enforce -qmax:\n%s", nvRelayCmd)
	}
	for _, want := range []string{
		"hwdownload,format=bgra,scale=1728:972:flags=fast_bilinear,format=nv12",
		"-g 60",
		"-b:v 1200k",
		"-maxrate 1320k",
		"-bufsize 400k",
	} {
		if !strings.Contains(nvRelayCmd, want) {
			t.Fatalf("NVIDIA relay scaled args missing %q:\n%s", want, nvRelayCmd)
		}
	}

	// 6. Manual 4K over Relay (TightPacing=true) also enforces compact VBV, 2s GOP, and omits -qmax
	nvRelay4K := buildDirectVideoArgs(DirectVideoOptions{
		SrcWidth:    3840,
		SrcHeight:   2160,
		FPS:         60,
		BitrateKbps: 22000,
		TightPacing: true,
	}, "h264_nvenc", false, true)
	nvRelay4KCmd := join(nvRelay4K.Args)
	if strings.Contains(nvRelay4KCmd, "-qmax") {
		t.Fatalf("Relay TightPacing 4K stream must omit -qmax so encoder obeys VBV ceiling:\n%s", nvRelay4KCmd)
	}
	for _, want := range []string{"-g 120", "-maxrate 24200k", "-bufsize 4500k"} {
		if !strings.Contains(nvRelay4KCmd, want) {
			t.Fatalf("NVIDIA relay 4K args missing %q:\n%s", want, nvRelay4KCmd)
		}
	}
}
