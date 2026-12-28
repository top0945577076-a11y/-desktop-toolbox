//go:build darwin && cgo

package mac

/*
#include <stdlib.h>
#include "native.h"
*/
import "C"

import (
	"fmt"
	"strings"
	"unsafe"
)

//export dtGoActionBar
func dtGoActionBar(i C.int) {
	if f := getHandlers().OnActionBar; f != nil {
		go f(int(i))
	}
}

//export dtGoSelTranslate
func dtGoSelTranslate(text *C.char, x, y C.double) {
	if f := getHandlers().OnSelTranslate; f != nil {
		go f(C.GoString(text), float64(x), float64(y))
	}
}

//export dtGoPopupAction
func dtGoPopupAction() {
	if f := getHandlers().OnPopupAction; f != nil {
		go f()
	}
}

//export dtGoPopupClosed
func dtGoPopupClosed() {
	if f := getHandlers().OnPopupClosed; f != nil {
		go f()
	}
}

func cstr(s string) (*C.char, func()) {
	c := C.CString(s)
	return c, func() { C.free(unsafe.Pointer(c)) }
}

// SetTrayIcon 设置菜单栏图标（PNG 模板图）。需在 ShowTray 之后调用。
func SetTrayIcon(png []byte) {
	if len(png) == 0 {
		return
	}
	p := C.CBytes(png)
	defer C.free(p)
	C.dtTraySetIcon(p, C.int(len(png)))
}

// ShowHUD 屏幕下方显示 1.8 秒的轻提示。
func ShowHUD(text string) {
	c, f := cstr(text)
	defer f()
	C.dtShowHUD(c)
}

// ShowActionBar 在鼠标附近显示悬浮工具栏（按钮文字列表），点击回调 Handlers.OnActionBar。
func ShowActionBar(labels []string) {
	c, f := cstr(strings.Join(labels, "\n"))
	defer f()
	C.dtShowActionBar(c)
}

// HideActionBar 收起悬浮工具栏。
func HideActionBar() { C.dtHideActionBar() }

// AXTrusted 是否已获得“辅助功能”权限；prompt 为 true 时未授权会弹出系统对话框。
func AXTrusted(prompt bool) bool {
	p := 0
	if prompt {
		p = 1
	}
	return C.dtAXTrusted(C.int(p)) != 0
}

// SelectedText 通过辅助功能读取前台程序中选中的文字。
func SelectedText() string {
	c := C.dtSelectedText()
	if c == nil {
		return ""
	}
	defer C.free(unsafe.Pointer(c))
	return C.GoString(c)
}

// PostCopy 模拟按下 ⌘C。
func PostCopy() { C.dtPostCopy() }

// MouseLocation 鼠标位置（Cocoa 全局坐标）。
func MouseLocation() (x, y float64) {
	var cx, cy C.double
	C.dtMouseLocation(&cx, &cy)
	return float64(cx), float64(cy)
}

// SelMonitor 开启 / 关闭划词监听（选中文字后在鼠标旁显示“译”按钮）。
func SelMonitor(on bool) {
	v := 0
	if on {
		v = 1
	}
	C.dtSelMonitor(C.int(v))
}

// ShowTransPopup 在 (x, y) 附近显示翻译小窗。
func ShowTransPopup(x, y float64, src string) {
	c, f := cstr(src)
	defer f()
	C.dtShowTransPopup(C.double(x), C.double(y), c)
}

// SetTransPopup 更新翻译小窗内容；action 非空时显示额外按钮。
func SetTransPopup(text, status, action string) {
	ct, f1 := cstr(text)
	defer f1()
	cs, f2 := cstr(status)
	defer f2()
	ca, f3 := cstr(action)
	defer f3()
	C.dtSetTransPopup(ct, cs, ca)
}

// HideTransPopup 关闭翻译小窗。
func HideTransPopup() { C.dtHideTransPopup() }

// ErrKeychainNotFound 钥匙串中没有该项。
var ErrKeychainNotFound = fmt.Errorf("钥匙串中没有该项")

// KeychainSet 保存到登录钥匙串（通用密码）。
func KeychainSet(service, account string, data []byte) error {
	cs, f1 := cstr(service)
	defer f1()
	ca, f2 := cstr(account)
	defer f2()
	var p unsafe.Pointer
	if len(data) > 0 {
		p = C.CBytes(data)
		defer C.free(p)
	}
	if st := C.dtKeychainSet(cs, ca, p, C.int(len(data))); st != 0 {
		return fmt.Errorf("无法写入钥匙串（OSStatus %d）", int(st))
	}
	return nil
}

// KeychainGet 读取钥匙串项。
func KeychainGet(service, account string) ([]byte, error) {
	cs, f1 := cstr(service)
	defer f1()
	ca, f2 := cstr(account)
	defer f2()
	var out unsafe.Pointer
	var n C.int
	st := C.dtKeychainGet(cs, ca, &out, &n)
	if st == -25300 {
		return nil, ErrKeychainNotFound
	}
	if st != 0 {
		return nil, fmt.Errorf("无法读取钥匙串（OSStatus %d）", int(st))
	}
	defer C.free(out)
	return C.GoBytes(out, n), nil
}

// KeychainDelete 删除钥匙串项（不存在也视为成功）。
func KeychainDelete(service, account string) error {
	cs, f1 := cstr(service)
	defer f1()
	ca, f2 := cstr(account)
	defer f2()
	if st := C.dtKeychainDelete(cs, ca); st != 0 {
		return fmt.Errorf("无法删除钥匙串项（OSStatus %d）", int(st))
	}
	return nil
}
