//go:build darwin

package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"

	"desktoptoolbox/internal/mac"
)

// 菜单栏图标（单色模板图，由 build/darwin/make_icons.py 生成）。
//
//go:embed build/darwin/tray.png
var trayIconPNG []byte

// indexedFileCount Spotlight 已索引的主目录文件数（超级搜索卡片显示）。
func indexedFileCount() int64 {
	home, err := os.UserHomeDir()
	if err != nil {
		return -1
	}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "/usr/bin/mdfind", "-count", "-onlyin", home, "kMDItemFSName == '*'").Output()
	if err != nil {
		return -1
	}
	n, err := strconv.ParseInt(strings.TrimSpace(string(out)), 10, 64)
	if err != nil {
		return -1
	}
	return n
}

// guiSelfTest CI 用：程序以 DT_GUI_SELFTEST=<报告路径> 启动时，界面启动 6 秒后记录热键 / 菜单栏 / 权限 / AI 引擎状态并退出。
func (a *App) guiSelfTest(report string) {
	time.Sleep(6 * time.Second)
	rep := map[string]any{"version": AppVersion, "hotkeysTotal": len(hotkeys), "hotkeysFailed": a.hkFailed,
		"initErrors": a.initErrs, "screenCapture": mac.ScreenCaptureAllowed(), "accessibility": mac.AXTrusted(false),
		"windowVisible": mac.IsMainWindowVisible(), "resDir": a.resDir, "dataDir": a.dataDir}
	_, perr := os.Stat(a.conv.Python)
	_, ferr := os.Stat(a.ffmpeg)
	rep["python"] = perr == nil
	rep["ffmpeg"] = ferr == nil
	a.aiInit()
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	res, err := a.ai.vision.Call(ctx, "ping", nil, nil)
	cancel()
	if err != nil {
		rep["engine"] = "错误：" + err.Error()
	} else {
		rep["engine"] = json.RawMessage(res)
	}
	st, err := a.GetAIStatus()
	if err == nil {
		rep["aiComponents"] = len(st.Components)
		rep["ramGB"] = st.RAMGB
		rep["recommend"] = st.Recommend
	}
	rep["chatProviders"] = len(a.ChatGetConfig().Providers)
	b, _ := json.MarshalIndent(rep, "", " ")
	_ = os.MkdirAll(filepath.Dir(report), 0o755)
	_ = os.WriteFile(report, b, 0o644)
	runtime.Quit(a.ctx)
}
