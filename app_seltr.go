//go:build windows || darwin

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"

	"desktoptoolbox/internal/aiengine"
)

// 划词翻译：在任意程序中选中文字 → “译”按钮（macOS）/ 快捷键 → 本地大模型自动中⇄英翻译。

type seltrState struct {
	mu        sync.Mutex
	cancel    context.CancelFunc
	seq       int
	skipClip  time.Time // 模拟复制期间不记入剪贴板历史
	lastSrc   string
	lastOut   string
	lastDir   string
	lastError string
}

func (a *App) clipSkipped() bool {
	a.seltr.mu.Lock()
	defer a.seltr.mu.Unlock()
	return time.Now().Before(a.seltr.skipClip)
}

func (a *App) skipClipFor(d time.Duration) {
	a.seltr.mu.Lock()
	a.seltr.skipClip = time.Now().Add(d)
	a.seltr.mu.Unlock()
}

// SetSelTranslate 开启 / 关闭“划词后显示‘译’按钮”。
func (a *App) SetSelTranslate(on bool) {
	a.mu.Lock()
	a.settings.SelTransOff = !on
	a.saveSettings()
	a.mu.Unlock()
	a.applySelTrans(on)
}

func (a *App) selTransOn() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return !a.settings.SelTransOff
}

func dirLabel(d string) string {
	if d == "zh2en" {
		return "中→英"
	}
	return "英→中"
}

// runSelTranslate 翻译选中的文字。update(text, status, action) 推送到翻译小窗（或主窗口）。
func (a *App) runSelTranslate(text string, update func(text, status, action string)) {
	text = strings.TrimSpace(text)
	if text == "" {
		update("", "没有检测到选中的文字", "")
		return
	}
	a.aiInit()
	a.seltr.mu.Lock()
	if a.seltr.cancel != nil {
		a.seltr.cancel()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	a.seltr.cancel = cancel
	a.seltr.seq++
	seq := a.seltr.seq
	a.seltr.mu.Unlock()
	defer func() {
		a.seltr.mu.Lock()
		if a.seltr.seq == seq {
			a.seltr.cancel = nil
		}
		a.seltr.mu.Unlock()
		cancel()
	}()

	if miss := a.AIMissing("seltr"); len(miss) > 0 {
		var size int64
		if m, err := aiengine.LoadManifest(); err == nil {
			for _, id := range miss {
				if c, err := m.Component(id); err == nil {
					size += c.TotalSize(aiengine.Platform())
				}
			}
		}
		update(fmt.Sprintf("划词翻译使用本机离线大模型，第一次使用需要先下载“大模型运行程序”和 Qwen3 模型（约 %.1f GB），下载后完全离线。", float64(size)/(1<<30)),
			"尚未下载本地大模型", "打开设置")
		return
	}
	update("", "正在加载本地大模型…", "")
	model := llmLabel(a.currentLLM())
	last := time.Time{}
	res, err := a.ai.vision.Call(ctx, "translate", map[string]any{"text": text, "direction": "auto", "model": a.currentLLM()},
		func(ev aiengine.Event) {
			if ev.Event != "partial" || time.Since(last) < 80*time.Millisecond {
				return
			}
			last = time.Now()
			var d struct{ Text string }
			if json.Unmarshal(ev.Data, &d) == nil {
				update(d.Text, "正在翻译…（本地模型 "+model+"）", "")
			}
		})
	if err != nil {
		if err == aiengine.ErrCanceled || ctx.Err() != nil {
			return
		}
		update("", "翻译失败："+err.Error(), "")
		return
	}
	var r struct{ Text, Direction string }
	_ = json.Unmarshal(res, &r)
	update(r.Text, "本地模型 "+model+" · "+dirLabel(r.Direction), "")
	a.seltr.mu.Lock()
	a.seltr.lastSrc, a.seltr.lastOut, a.seltr.lastDir = text, r.Text, r.Direction
	a.seltr.mu.Unlock()
	runtime.EventsEmit(a.ctx, "seltr:done", map[string]any{"src": text, "text": r.Text, "direction": r.Direction})
}

// cancelSelTranslate 关闭翻译小窗时停止翻译。
func (a *App) cancelSelTranslate() {
	a.seltr.mu.Lock()
	if a.seltr.cancel != nil {
		a.seltr.cancel()
	}
	a.seltr.mu.Unlock()
}
