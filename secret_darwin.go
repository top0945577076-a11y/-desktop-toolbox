//go:build darwin

package main

import (
	"errors"

	"desktoptoolbox/internal/mac"
)

// macOS：API Key 保存在登录钥匙串（通用密码，服务名 = Bundle ID）。

func (a *App) secretSet(name, value string) error {
	return mac.KeychainSet(BundleID, name, []byte(value))
}

func (a *App) secretGet(name string) (string, error) {
	b, err := mac.KeychainGet(BundleID, name)
	if errors.Is(err, mac.ErrKeychainNotFound) {
		return "", nil
	}
	return string(b), err
}

func (a *App) secretDelete(name string) error { return mac.KeychainDelete(BundleID, name) }
