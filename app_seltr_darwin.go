//go:build darwin

package main

import (
	"strings"
	"time"

	"desktoptoolbox/internal/mac"
)

func (a *App) applySelTrans(on bool) {
	if on && !mac.AXTrusted(false) {
		mac.AXTrusted(true) // 弹出系统“辅助功能”授权对话框
	}
	mac.SelMonitor(on)
}

// RequestAccessibility 请求“辅助功能”权限（划词翻译读取选中文字需要），返回是否已授权。
func (a *App) RequestAccessibility() bool {
	if mac.AXTrusted(true) {
		return true
	}
	_ = a.OpenPrivacySettings("accessibility")
	return false
}

// onSelTranslate 点击了“译”按钮。
func (a *App) onSelTranslate(text string, x, y float64) {
	mac.ShowTransPopup(x, y, text)
	a.runSelTranslate(text, mac.SetTransPopup)
}

// translateSelection 快捷键：翻译当前选中的文字。
func (a *App) translateSelection() {
	if !mac.AXTrusted(false) {
		mac.AXTrusted(true)
		_ = a.OpenPrivacySettings("accessibility")
		mac.ShowHUD("划词翻译需要“辅助功能”权限：请在系统设置中打开“花菜桌面工具箱”，然后重试")
		return
	}
	text := mac.SelectedText()
	if strings.TrimSpace(text) == "" {
		text = a.copySelection()
	}
	if strings.TrimSpace(text) == "" {
		mac.ShowHUD("没有检测到选中的文字")
		return
	}
	x, y := mac.MouseLocation()
	mac.ShowTransPopup(x, y, text)
	a.runSelTranslate(text, mac.SetTransPopup)
}

// copySelection 读不到辅助功能选中文字时：模拟 ⌘C 读取，再恢复原来的剪贴板内容。
func (a *App) copySelection() string {
	a.skipClipFor(2 * time.Second)
	before := mac.ClipboardChangeCount()
	kind, oldText, oldPNG := mac.ReadClipboard()
	// 等用户松开快捷键的修饰键，避免变成 ⌘⌥C
	time.Sleep(180 * time.Millisecond)
	mac.PostCopy()
	var text string
	for i := 0; i < 15; i++ {
		time.Sleep(50 * time.Millisecond)
		if mac.ClipboardChangeCount() != before {
			k, t, _ := mac.ReadClipboard()
			if k == mac.ClipText {
				text = t
			}
			break
		}
	}
	if mac.ClipboardChangeCount() != before {
		switch kind {
		case mac.ClipText:
			_ = mac.SetClipboardText(oldText)
		case mac.ClipImage:
			_ = mac.SetClipboardPNG(oldPNG)
		}
	}
	return text
}
