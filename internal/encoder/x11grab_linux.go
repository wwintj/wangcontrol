//go:build linux

package encoder

import (
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"runtime"
	"sync"
)

// DirectX11Stream wraps a persistent Linux FFmpeg x11grab (MIT-SHM) or zero-copy kmsgrab -> H.264/HEVC stream.
// Compared to per-frame Go xproto.GetImage + RGBA stdin pipe, x11grab/kmsgrab captures directly inside
// FFmpeg's C/VAAPI pipeline and encodes with VAAPI/NVENC/QSV or multi-slice libx264, eliminating Unix-socket
// copies, Go GC churn, and rawvideo pipe serialization.
type DirectX11Stream struct {
	width       int
	height      int
	fps         int
	bitrateKbps int
	encoderName string
	hevc        bool
	kmsGrab     bool

	cmd     *exec.Cmd
	stdout  io.ReadCloser
	stderr  *tailBuffer
	outCh   chan H264Unit
	closeCh chan struct{}
	once    sync.Once
}

// NewDirectX11Stream spawns a low-latency Linux x11grab MIT-SHM capture & encode stream.
func NewDirectX11Stream(opts DirectX11Options) (*DirectX11Stream, error) {
	if !ProbeX11Grab() {
		return nil, fmt.Errorf("ffmpeg x11grab device unavailable")
	}

	var enc string
	useHEVC := false
	if opts.PreferHEVC {
		if ok, hevcEnc := ProbeHEVC(); ok && hevcEnc != "" {
			enc = hevcEnc
			useHEVC = true
		}
	}
	if enc == "" {
		ok, h264Enc := ProbeH264()
		if !ok || h264Enc == "" {
			return nil, fmt.Errorf("no video encoder available")
		}
		enc = h264Enc
	}

	probeMu.Lock()
	ffPath := cachedFFmpeg
	probeMu.Unlock()
	if ffPath == "" {
		return nil, fmt.Errorf("ffmpeg path missing")
	}

	var spec x11GrabSpec
	var err error
	useKMS := false
	if opts.CPUCount <= 0 {
		opts.CPUCount = runtime.NumCPU()
	}
	if enc == "h264_vaapi" || enc == "hevc_vaapi" {
		if opts.VAAPIRCMode == "" {
			opts.VAAPIRCMode = getVAAPIRCMode(enc)
		}
		if opts.SingleDisplay {
			if kmsOK, card := ProbeKMSGrab(); kmsOK && card != "" {
				if kmsSpec, kmsErr := buildKMSGrabArgs(opts, card, enc, useHEVC); kmsErr == nil {
					spec = kmsSpec
					useKMS = true
					log.Printf("[encoder] zero-copy kmsgrab active on %s -> %s (%dx%d@%dfps, rc=%s)",
						card, enc, kmsSpec.OutWidth, kmsSpec.OutHeight, kmsSpec.FPS, opts.VAAPIRCMode)
				}
			}
		}
		if !useKMS && !opts.UseVAAPIScale {
			opts.UseVAAPIScale = ProbeVAAPIScale()
		}
	}
	if !useKMS {
		spec, err = buildX11GrabArgs(opts, enc, useHEVC)
		if err != nil {
			return nil, err
		}
	}

	cmd := exec.Command(ffPath, spec.Args...)
	cmd.Env = mergeX11Env(os.Environ(), opts.Display, opts.XAuth)
	hideConsoleWindow(cmd)
	stderrTail := &tailBuffer{max: 1024}
	cmd.Stderr = stderrTail
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		_ = stdout.Close()
		return nil, err
	}

	s := &DirectX11Stream{
		width:       spec.OutWidth,
		height:      spec.OutHeight,
		fps:         spec.FPS,
		bitrateKbps: spec.BitrateKbps,
		encoderName: enc,
		hevc:        useHEVC,
		kmsGrab:     useKMS,
		cmd:         cmd,
		stdout:      stdout,
		stderr:      stderrTail,
		outCh:       make(chan H264Unit, 4),
		closeCh:     make(chan struct{}),
	}
	go readAnnexBLoop(s.stdout, s.outCh, s.closeCh, useHEVC)
	return s, nil
}

func (s *DirectX11Stream) Width() int              { return s.width }
func (s *DirectX11Stream) Height() int             { return s.height }
func (s *DirectX11Stream) FPS() int                { return s.fps }
func (s *DirectX11Stream) Encoder() string         { return s.encoderName }
func (s *DirectX11Stream) IsHEVC() bool            { return s.hevc }
func (s *DirectX11Stream) IsKMSGrab() bool         { return s.kmsGrab }
func (s *DirectX11Stream) Frames() <-chan H264Unit { return s.outCh }
func (s *DirectX11Stream) StderrTail() string {
	if s.stderr == nil {
		return ""
	}
	return s.stderr.String()
}

func (s *DirectX11Stream) Close() error {
	s.once.Do(func() {
		close(s.closeCh)
		_ = s.stdout.Close()
		if s.cmd.Process != nil {
			_ = s.cmd.Process.Kill()
		}
		_ = s.cmd.Wait()
	})
	return nil
}
