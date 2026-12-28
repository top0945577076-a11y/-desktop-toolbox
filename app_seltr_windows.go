//go:build windows

package main

import (
	"strings"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"

	"desktoptoolbox/internal/win"
)

// Windows 版：暂不显示“译”悬浮按钮；用快捷键 Ctrl+Alt+T 复制当前选中的文字，在主窗口“划词翻译”页翻译。

func (a *App) applySelTrans(on bool) {}

// RequestAccessibility Windows 不需要额外权限。
func (a *App) RequestAccessibility() bool { return true }

func (a *App) translateSelection() {
	a.skipClipFor(2 * time.Second)
	text := win.CopySelectionText()
	a.showMain("seltr")
	if strings.TrimSpace(text) == "" {
		runtime.EventsEmit(a.ctx, "seltr:text", map[string]any{"text": "", "error": "没有检测到选中的文字：请先选中文字再按 Ctrl+Alt+T"})
		return
	}
	runtime.EventsEmit(a.ctx, "seltr:text", map[string]any{"text": text})
}
