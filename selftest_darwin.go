//go:build darwin

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"desktoptoolbox/internal/aiengine"
	"desktoptoolbox/internal/mac"
)

// runSelfTest：`花菜桌面工具箱.app/Contents/MacOS/DesktopToolbox --selftest [报告.json]`
// 不启动界面，检查内置组件：Python 与转换脚本、FFmpeg、AI 引擎（ping + 已安装组件导入）、
// AI 组件清单是否包含本机平台、钥匙串读写。返回值 0 = 全部通过。
func runSelfTest(report string) int {
	app := NewApp()
	rep := map[string]any{"version": AppVersion, "platform": aiengine.Platform(), "resDir": app.resDir}
	var failed []string
	check := func(name string, err error) {
		if err != nil {
			rep[name] = "失败：" + err.Error()
			failed = append(failed, name)
		} else if _, ok := rep[name]; !ok {
			rep[name] = "ok"
		}
	}

	// 1. 内置 Python + 转换脚本
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	check("convert", app.conv.SelfTest(ctx))
	cancel()

	// 2. FFmpeg
	out, err := exec.Command(app.ffmpeg, "-hide_banner", "-version").Output()
	if err == nil {
		rep["ffmpeg"] = strings.SplitN(string(out), "\n", 2)[0]
	}
	check("ffmpeg", err)

	// 3. AI 引擎
	root := filepath.Join(os.TempDir(), "dt-selftest-ai")
	if r := os.Getenv("DT_AI_ROOT"); r != "" {
		root = r
	}
	eng := &aiengine.Engine{Python: app.conv.Python, Script: filepath.Join(app.resDir, "ai-engine", "dtai_main.py"),
		Root: root, FFmpeg: app.ffmpeg}
	ctx, cancel = context.WithTimeout(context.Background(), 2*time.Minute)
	res, err := eng.Call(ctx, "ping", nil, nil)
	if err == nil {
		rep["engine"] = json.RawMessage(res)
		var st json.RawMessage
		if st, err = eng.Call(ctx, "selftest", nil, nil); err == nil {
			rep["engineSelftest"] = st
			var m map[string]any
			_ = json.Unmarshal(st, &m)
			if base, ok := m["base"].(map[string]any); ok {
				for k, v := range base {
					if v != "ok" {
						err = fmt.Errorf("内置模块 %s：%v", k, v)
					}
				}
			}
			for _, k := range []string{"py-ort", "py-ocr", "py-speech"} {
				if v, ok := m[k]; ok && v != "ok" && v != "not installed" {
					err = fmt.Errorf("%s：%v", k, v)
				}
			}
		}
	}
	cancel()
	eng.Stop()
	check("engine", err)

	// 4. 组件清单包含本机平台
	m, err := aiengine.LoadManifest()
	if err == nil {
		var sizes = map[string]int64{}
		for i := range m.Components {
			c := &m.Components[i]
			if len(c.FilesFor(aiengine.Platform())) == 0 {
				err = fmt.Errorf("组件 %s 不支持 %s", c.ID, aiengine.Platform())
				break
			}
			sizes[c.ID] = c.TotalSize(aiengine.Platform())
		}
		rep["componentSizes"] = sizes
	}
	check("manifest", err)

	// 5. 钥匙串读写（AI 问答的 API Key）
	const acct = "selftest"
	err = mac.KeychainSet(BundleID, acct, []byte("dt-selftest-秘钥"))
	if err == nil {
		var b []byte
		b, err = mac.KeychainGet(BundleID, acct)
		if err == nil && string(b) != "dt-selftest-秘钥" {
			err = fmt.Errorf("读回的内容不一致")
		}
		if derr := mac.KeychainDelete(BundleID, acct); err == nil {
			err = derr
		}
	}
	// 钥匙串在无人值守的 CI 中可能被锁定：只记录为警告，不算失败
	if err != nil {
		rep["keychain"] = "警告：" + err.Error()
	} else {
		rep["keychain"] = "ok"
	}

	rep["failed"] = failed
	b, _ := json.MarshalIndent(rep, "", " ")
	fmt.Println(string(b))
	if report != "" {
		_ = os.WriteFile(report, b, 0o644)
	}
	if len(failed) > 0 {
		return 1
	}
	return 0
}
