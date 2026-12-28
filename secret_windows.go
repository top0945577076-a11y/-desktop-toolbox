//go:build windows

package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Windows：API Key 用 DPAPI（CryptProtectData，绑定当前用户）加密后保存在 %APPDATA%\DesktopToolbox\secrets\<名称>.bin。

var dpapiEntropy = []byte("DesktopToolbox.secret.v1")

func blob(b []byte) *windows.DataBlob {
	if len(b) == 0 {
		return &windows.DataBlob{}
	}
	return &windows.DataBlob{Size: uint32(len(b)), Data: &b[0]}
}

func blobBytes(d *windows.DataBlob) []byte {
	if d.Data == nil || d.Size == 0 {
		return nil
	}
	out := make([]byte, d.Size)
	copy(out, unsafe.Slice(d.Data, d.Size))
	windows.LocalFree(windows.Handle(unsafe.Pointer(d.Data)))
	return out
}

func (a *App) secretPath(name string) (string, error) {
	if name == "" || strings.ContainsAny(name, `/\.:`) {
		return "", errors.New("无效的名称")
	}
	return filepath.Join(a.dataDir, "secrets", name+".bin"), nil
}

func (a *App) secretSet(name, value string) error {
	p, err := a.secretPath(name)
	if err != nil {
		return err
	}
	var out windows.DataBlob
	if err := windows.CryptProtectData(blob([]byte(value)), nil, blob(dpapiEntropy), 0, nil,
		windows.CRYPTPROTECT_UI_FORBIDDEN, &out); err != nil {
		return err
	}
	enc := blobBytes(&out)
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		return err
	}
	return os.WriteFile(p, enc, 0o600)
}

func (a *App) secretGet(name string) (string, error) {
	p, err := a.secretPath(name)
	if err != nil {
		return "", err
	}
	enc, err := os.ReadFile(p)
	if os.IsNotExist(err) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	var out windows.DataBlob
	if err := windows.CryptUnprotectData(blob(enc), nil, blob(dpapiEntropy), 0, nil,
		windows.CRYPTPROTECT_UI_FORBIDDEN, &out); err != nil {
		return "", errors.New("无法解密已保存的 API Key（可能是换了 Windows 账户），请重新填写")
	}
	return string(blobBytes(&out)), nil
}

func (a *App) secretDelete(name string) error {
	p, err := a.secretPath(name)
	if err != nil {
		return err
	}
	if err := os.Remove(p); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}
