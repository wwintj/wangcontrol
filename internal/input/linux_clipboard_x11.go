//go:build linux

package input

import (
	"encoding/binary"
	"os"
	"sync"

	"github.com/jezek/xgb"
	"github.com/jezek/xgb/xproto"
)

// x11ClipboardHelper owns the X11 CLIPBOARD selection natively over a dedicated xgb connection
// so Unicode / CJK text commits paste into Ubuntu GUI apps (Chrome, VS Code, Electron, GTK/Qt)
// in ~2-5ms with zero subprocesses and zero XChangeKeyboardMapping rebuild storms.
type x11ClipboardHelper struct {
	displayName string
	xauthPath   string

	conn *xgb.Conn
	win  xproto.Window

	atomClipboard     xproto.Atom
	atomTargets       xproto.Atom
	atomTimestamp     xproto.Atom
	atomUTF8String    xproto.Atom
	atomTextPlainUTF8 xproto.Atom
	atomTextPlain     xproto.Atom
	atomString        xproto.Atom
	atomText          xproto.Atom
	atomAtom          xproto.Atom
	atomInteger       xproto.Atom

	mu     sync.RWMutex
	text   string
	closed bool
}

func internX11Atom(conn *xgb.Conn, name string) (xproto.Atom, error) {
	rep, err := xproto.InternAtom(conn, false, uint16(len(name)), name).Reply()
	if err != nil {
		return 0, err
	}
	return rep.Atom, nil
}

func newX11ClipboardHelper(displayName, xauthPath string) (*x11ClipboardHelper, error) {
	if xauthPath != "" {
		_ = os.Setenv("XAUTHORITY", xauthPath)
	} else {
		_ = os.Unsetenv("XAUTHORITY")
	}
	conn, err := xgb.NewConnDisplay(displayName)
	if err != nil {
		return nil, err
	}
	setup := xproto.Setup(conn)
	if setup == nil || len(setup.Roots) == 0 {
		conn.Close()
		return nil, os.ErrInvalid
	}
	scr := setup.DefaultScreen(conn)
	wid, err := xproto.NewWindowId(conn)
	if err != nil {
		conn.Close()
		return nil, err
	}
	if err := xproto.CreateWindowChecked(
		conn, 0, wid, scr.Root,
		0, 0, 1, 1, 0,
		xproto.WindowClassInputOnly,
		xproto.WindowClassCopyFromParent,
		0, nil,
	).Check(); err != nil {
		conn.Close()
		return nil, err
	}

	h := &x11ClipboardHelper{
		displayName: displayName,
		xauthPath:   xauthPath,
		conn:        conn,
		win:         wid,
	}
	atoms := []struct {
		name string
		dst  *xproto.Atom
	}{
		{"CLIPBOARD", &h.atomClipboard},
		{"TARGETS", &h.atomTargets},
		{"TIMESTAMP", &h.atomTimestamp},
		{"UTF8_STRING", &h.atomUTF8String},
		{"text/plain;charset=utf-8", &h.atomTextPlainUTF8},
		{"text/plain", &h.atomTextPlain},
		{"STRING", &h.atomString},
		{"TEXT", &h.atomText},
		{"ATOM", &h.atomAtom},
		{"INTEGER", &h.atomInteger},
	}
	for _, a := range atoms {
		atom, err := internX11Atom(conn, a.name)
		if err != nil {
			conn.Close()
			return nil, err
		}
		*a.dst = atom
	}

	go h.serveLoop()
	return h, nil
}

func (h *x11ClipboardHelper) setText(text string) bool {
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		return false
	}
	h.text = text
	h.mu.Unlock()

	xproto.SetSelectionOwner(h.conn, h.win, h.atomClipboard, xproto.TimeCurrentTime)
	// Synchronous round-trip barrier guarantees Xorg has committed our CLIPBOARD ownership
	// before the separate XTest connection injects Ctrl+V into the target application.
	rep, err := xproto.GetSelectionOwner(h.conn, h.atomClipboard).Reply()
	return err == nil && rep != nil && rep.Owner == h.win
}

func (h *x11ClipboardHelper) serveLoop() {
	for {
		ev, xerr := h.conn.WaitForEvent()
		if ev == nil && xerr == nil {
			return
		}
		req, ok := ev.(xproto.SelectionRequestEvent)
		if !ok {
			continue
		}
		h.handleSelectionRequest(req)
	}
}

func (h *x11ClipboardHelper) handleSelectionRequest(req xproto.SelectionRequestEvent) {
	prop := req.Property
	if prop == 0 {
		prop = req.Target
	}
	notify := xproto.SelectionNotifyEvent{
		Time:      req.Time,
		Requestor: req.Requestor,
		Selection: req.Selection,
		Target:    req.Target,
		Property:  0,
	}

	switch req.Target {
	case h.atomTargets:
		supported := []xproto.Atom{
			h.atomTargets,
			h.atomTimestamp,
			h.atomUTF8String,
			h.atomTextPlainUTF8,
			h.atomTextPlain,
			h.atomString,
			h.atomText,
		}
		buf := make([]byte, len(supported)*4)
		for i, a := range supported {
			binary.LittleEndian.PutUint32(buf[i*4:(i+1)*4], uint32(a))
		}
		xproto.ChangeProperty(
			h.conn, xproto.PropModeReplace, req.Requestor,
			prop, h.atomAtom, 32, uint32(len(supported)), buf,
		)
		notify.Property = prop

	case h.atomTimestamp:
		var buf [4]byte
		binary.LittleEndian.PutUint32(buf[:], 0)
		xproto.ChangeProperty(
			h.conn, xproto.PropModeReplace, req.Requestor,
			prop, h.atomInteger, 32, 1, buf[:],
		)
		notify.Property = prop

	case h.atomUTF8String, h.atomTextPlainUTF8, h.atomTextPlain, h.atomString, h.atomText:
		h.mu.RLock()
		data := []byte(h.text)
		h.mu.RUnlock()
		xproto.ChangeProperty(
			h.conn, xproto.PropModeReplace, req.Requestor,
			prop, req.Target, 8, uint32(len(data)), data,
		)
		notify.Property = prop
	}

	xproto.SendEvent(h.conn, false, req.Requestor, 0, string(notify.Bytes()))
}

func (h *x11ClipboardHelper) close() {
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		return
	}
	h.closed = true
	h.mu.Unlock()
	h.conn.Close()
}
