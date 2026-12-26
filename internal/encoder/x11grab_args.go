package encoder

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

// DirectX11Options configures a Linux FFmpeg x11grab (X11 MIT-SHM shared-memory) or zero-copy kmsgrab
// direct capture + encode pipeline, bypassing Go XGetImage Unix-socket copies and raw RGBA stdin pipes.
type DirectX11Options struct {
	Display          string
	XAuth            string
	SrcX             int
	SrcY             int
	SrcWidth         int
	SrcHeight        int
	DstWidth         int
	DstHeight        int
	MonitorRefreshHz int
	FPS              int
	BitrateKbps      int
	PreferHEVC       bool
	SingleDisplay    bool   // True when host has a single active X11 display at (0,0), eligible for zero-copy kmsgrab
	CPUCount         int    // Optional host logical CPU count (0 = unconstrained) for software libx264 pacing on small VMs
	VAAPIRCMode      string // Verified VAAPI rate control mode ("VBR", "CQP", "CBR"); empty defaults to "VBR"
	UseVAAPIScale    bool   // Offload BGR0 -> NV12 color conversion & scaling to GPU scale_vaapi VPP hardware
	TightPacing      bool   // Strict anti-burst VBV pacing (1.1x maxrate, 0.33s VBV bucket) for Relay / narrow WAN
}

type x11GrabSpec struct {
	Args        []string
	OutWidth    int
	OutHeight   int
	FPS         int
	BitrateKbps int
}

func buildX11GrabArgs(opts DirectX11Options, enc string, useHEVC bool) (x11GrabSpec, error) {
	display := strings.TrimSpace(opts.Display)
	if display == "" {
		return x11GrabSpec{}, fmt.Errorf("missing X11 DISPLAY")
	}
	if opts.SrcWidth < 64 || opts.SrcHeight < 64 {
		return x11GrabSpec{}, fmt.Errorf("invalid X11 capture size %dx%d", opts.SrcWidth, opts.SrcHeight)
	}
	if enc == "" {
		return x11GrabSpec{}, fmt.Errorf("missing video encoder")
	}

	outW := opts.DstWidth
	outH := opts.DstHeight
	if outW <= 0 || outH <= 0 {
		outW = opts.SrcWidth
		outH = opts.SrcHeight
	}
	outW &= ^1
	outH &= ^1
	if outW < 64 || outH < 64 {
		return x11GrabSpec{}, fmt.Errorf("invalid output size %dx%d", outW, outH)
	}
	needScale := outW != opts.SrcWidth || outH != opts.SrcHeight

	fps := opts.FPS
	if fps <= 0 {
		fps = 60
	}
	if fps > 144 {
		fps = 144
	}
	if monHz := NormalizeMonitorRefreshHz(opts.MonitorRefreshHz); monHz >= 30 && fps > monHz {
		fps = monHz
	}
	// Software libx264 on GPU-less VMs shouldn't attempt 120fps bursts or saturate 2-4 vCPU KVM guests
	// (e.g. Unraid QXL/llvmpipe VMs), which would starve Xorg/GNOME and degrade input responsiveness.
	if enc == "libx264" {
		if fps > 60 {
			fps = 60
		}
		if opts.CPUCount > 0 && outW*outH >= 1_800_000 {
			if opts.CPUCount <= 2 && fps > 30 {
				fps = 30
			} else if opts.CPUCount <= 4 && fps > 45 {
				fps = 45
			}
		}
	}
	if !useHEVC {
		fps = ClampH264Level52FPS(outW, outH, fps)
	}

	bitrate := opts.BitrateKbps
	if bitrate <= 0 {
		bitrate = 10000
	}
	var maxRate, bufSize int
	if opts.TightPacing || bitrate <= 2500 {
		bufSize = bitrate / 3
		if bufSize < 350 {
			bufSize = 350
		}
		if bufSize > 4500 {
			bufSize = 4500
		}
		if bufSize > bitrate {
			bufSize = bitrate
		}
		maxRate = bitrate * 11 / 10
		if maxRate < bitrate+120 {
			maxRate = bitrate + 120
		}
	} else {
		bufSize = bitrate / 2
		if bufSize < 1000 {
			bufSize = bitrate
		}
		maxRate = bitrate * 4 / 3
	}

	srcX := opts.SrcX
	if srcX < 0 {
		srcX = 0
	}
	srcY := opts.SrcY
	if srcY < 0 {
		srcY = 0
	}
	inputSpec := fmt.Sprintf("%s+%d,%d", display, srcX, srcY)

	args := []string{"-hide_banner", "-loglevel", "error"}
	if enc == "h264_vaapi" || enc == "hevc_vaapi" {
		args = append(args, "-vaapi_device", "/dev/dri/renderD128")
	}
	args = append(args,
		"-fflags", "nobuffer",
		"-f", "x11grab",
		"-draw_mouse", "1",
		"-framerate", strconv.Itoa(fps),
		"-video_size", fmt.Sprintf("%dx%d", opts.SrcWidth, opts.SrcHeight),
		"-i", inputSpec,
		"-an",
	)

	switch enc {
	case "h264_vaapi", "hevc_vaapi":
		if opts.UseVAAPIScale {
			if needScale {
				args = append(args, "-vf", fmt.Sprintf("format=bgr0,hwupload,scale_vaapi=w=%d:h=%d:format=nv12", outW, outH))
			} else {
				args = append(args, "-vf", "format=bgr0,hwupload,scale_vaapi=format=nv12")
			}
		} else if needScale {
			args = append(args, "-vf", fmt.Sprintf("scale=%d:%d:flags=fast_bilinear,format=nv12,hwupload", outW, outH))
		} else {
			args = append(args, "-vf", "format=nv12,hwupload")
		}
	case "h264_nvenc", "hevc_nvenc", "h264_qsv", "hevc_qsv":
		if needScale {
			args = append(args, "-vf", fmt.Sprintf("scale=%d:%d:flags=fast_bilinear,format=nv12", outW, outH))
		} else {
			args = append(args, "-pix_fmt", "nv12")
		}
	default:
		// libx264 (or any software fallback): SIMD libswscale BGR0 -> YUV420p directly inside FFmpeg!
		if needScale {
			args = append(args, "-vf", fmt.Sprintf("scale=%d:%d:flags=fast_bilinear,format=yuv420p", outW, outH))
		} else {
			args = append(args, "-pix_fmt", "yuv420p")
		}
	}

	isVAAPI := enc == "h264_vaapi" || enc == "hevc_vaapi"
	vaapiCQP := isVAAPI && strings.EqualFold(strings.TrimSpace(opts.VAAPIRCMode), "CQP")
	args = append(args,
		"-c:v", enc,
		"-colorspace", "bt709",
		"-color_primaries", "bt709",
		"-color_trc", "bt709",
		"-g", strconv.Itoa(fps*2),
		"-bf", "0",
	)
	if !vaapiCQP {
		args = append(args,
			"-b:v", fmt.Sprintf("%dk", bitrate),
			"-maxrate", fmt.Sprintf("%dk", maxRate),
			"-bufsize", fmt.Sprintf("%dk", bufSize),
		)
	}
	if enc == "h264_nvenc" {
		args = append(args, "-level:v", "5.2")
	}
	if enc == "libx264" {
		args = append(args, "-threads", "0")
	}
	if isVAAPI {
		args = append(args, vaapiRCArgs(opts.VAAPIRCMode, bitrate)...)
	} else {
		args = append(args, encoderExtraArgs(enc)...)
		if !opts.TightPacing && (enc == "h264_nvenc" || enc == "hevc_nvenc") {
			args = append(args, nvencQPClampArgs(bitrate)...)
		}
	}
	outFmt := "h264"
	if useHEVC {
		outFmt = "hevc"
	}
	args = append(args, "-flush_packets", "1", "-f", outFmt, "pipe:1")

	return x11GrabSpec{
		Args:        args,
		OutWidth:    outW,
		OutHeight:   outH,
		FPS:         fps,
		BitrateKbps: bitrate,
	}, nil
}

// buildKMSGrabArgs constructs a true zero-copy Linux DRM/KMS -> VAAPI FFmpeg pipeline
// (`kmsgrab` -> `hwmap=derive_device=vaapi` -> `scale_vaapi` -> `h264_vaapi`/`hevc_vaapi`),
// keeping frames 100% inside GPU VRAM with zero Xorg XShmGetImage / glamor readback contention.
func buildKMSGrabArgs(opts DirectX11Options, cardPath, enc string, useHEVC bool) (x11GrabSpec, error) {
	card := strings.TrimSpace(cardPath)
	if card == "" {
		return x11GrabSpec{}, fmt.Errorf("missing DRM card device path")
	}
	if opts.SrcWidth < 64 || opts.SrcHeight < 64 {
		return x11GrabSpec{}, fmt.Errorf("invalid KMS capture size %dx%d", opts.SrcWidth, opts.SrcHeight)
	}
	if enc != "h264_vaapi" && enc != "hevc_vaapi" {
		return x11GrabSpec{}, fmt.Errorf("kmsgrab requires VAAPI encoder, got %q", enc)
	}

	outW := opts.DstWidth
	outH := opts.DstHeight
	if outW <= 0 || outH <= 0 {
		outW = opts.SrcWidth
		outH = opts.SrcHeight
	}
	outW &= ^1
	outH &= ^1
	if outW < 64 || outH < 64 {
		return x11GrabSpec{}, fmt.Errorf("invalid output size %dx%d", outW, outH)
	}
	needScale := outW != opts.SrcWidth || outH != opts.SrcHeight

	fps := opts.FPS
	if fps <= 0 {
		fps = 60
	}
	if fps > 144 {
		fps = 144
	}
	if monHz := NormalizeMonitorRefreshHz(opts.MonitorRefreshHz); monHz >= 30 && fps > monHz {
		fps = monHz
	}
	if !useHEVC {
		fps = ClampH264Level52FPS(outW, outH, fps)
	}

	bitrate := opts.BitrateKbps
	if bitrate <= 0 {
		bitrate = 10000
	}
	var maxRate, bufSize int
	if opts.TightPacing || bitrate <= 2500 {
		bufSize = bitrate / 3
		if bufSize < 350 {
			bufSize = 350
		}
		if bufSize > 4500 {
			bufSize = 4500
		}
		if bufSize > bitrate {
			bufSize = bitrate
		}
		maxRate = bitrate * 11 / 10
		if maxRate < bitrate+120 {
			maxRate = bitrate + 120
		}
	} else {
		bufSize = bitrate / 2
		if bufSize < 1000 {
			bufSize = bitrate
		}
		maxRate = bitrate * 4 / 3
	}

	vf := "hwmap=derive_device=vaapi,scale_vaapi=format=nv12"
	if needScale {
		vf = fmt.Sprintf("hwmap=derive_device=vaapi,scale_vaapi=w=%d:h=%d:format=nv12", outW, outH)
	}

	args := []string{
		"-hide_banner", "-loglevel", "error",
		"-device", card,
		"-fflags", "nobuffer",
		"-f", "kmsgrab",
		"-framerate", strconv.Itoa(fps),
		"-i", "-",
		"-an",
		"-vf", vf,
		"-c:v", enc,
		"-colorspace", "bt709",
		"-color_primaries", "bt709",
		"-color_trc", "bt709",
		"-g", strconv.Itoa(fps * 2),
		"-bf", "0",
	}
	if !strings.EqualFold(strings.TrimSpace(opts.VAAPIRCMode), "CQP") {
		args = append(args,
			"-b:v", fmt.Sprintf("%dk", bitrate),
			"-maxrate", fmt.Sprintf("%dk", maxRate),
			"-bufsize", fmt.Sprintf("%dk", bufSize),
		)
	}
	args = append(args, vaapiRCArgs(opts.VAAPIRCMode, bitrate)...)
	outFmt := "h264"
	if useHEVC {
		outFmt = "hevc"
	}
	args = append(args, "-flush_packets", "1", "-f", outFmt, "pipe:1")

	return x11GrabSpec{
		Args:        args,
		OutWidth:    outW,
		OutHeight:   outH,
		FPS:         fps,
		BitrateKbps: bitrate,
	}, nil
}

// hasXorgSWCursorConfig reports whether Xorg configuration explicitly enables SWcursor so the
// mouse pointer is rendered into the DRM primary plane (making zero-copy kmsgrab cursor-visible).
func hasXorgSWCursorConfig() bool {
	var paths []string
	if matches, err := filepath.Glob("/etc/X11/xorg.conf.d/*.conf"); err == nil {
		sort.Strings(matches)
		paths = append(paths, matches...)
	}
	paths = append(paths, "/etc/X11/xorg.conf")
	return hasXorgSWCursorConfigInPaths(paths)
}

func hasXorgSWCursorConfigInPaths(paths []string) bool {
	for _, p := range paths {
		data, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		if parseXorgSWCursorContent(string(data)) {
			return true
		}
	}
	return false
}

func parseXorgSWCursorContent(content string) bool {
	for _, rawLine := range strings.Split(content, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if idx := strings.IndexByte(line, '#'); idx >= 0 {
			line = strings.TrimSpace(line[:idx])
		}
		fields := strings.Fields(line)
		if len(fields) < 3 {
			continue
		}
		if !strings.EqualFold(fields[0], "Option") {
			continue
		}
		key := strings.Trim(fields[1], `"'`)
		val := strings.Trim(fields[2], `"'`)
		if strings.EqualFold(key, "SWcursor") {
			switch strings.ToLower(val) {
			case "on", "true", "yes", "1":
				return true
			}
		}
	}
	return false
}

// mergeX11Env returns a copy of base environment variables with DISPLAY and XAUTHORITY
// cleanly replaced (omitting XAUTHORITY if empty so libxcb uses default auth lookup).
func mergeX11Env(base []string, display, xauth string) []string {
	out := make([]string, 0, len(base)+2)
	for _, kv := range base {
		if strings.HasPrefix(kv, "DISPLAY=") || strings.HasPrefix(kv, "XAUTHORITY=") {
			continue
		}
		out = append(out, kv)
	}
	if d := strings.TrimSpace(display); d != "" {
		out = append(out, "DISPLAY="+d)
	}
	if a := strings.TrimSpace(xauth); a != "" {
		out = append(out, "XAUTHORITY="+a)
	}
	return out
}
