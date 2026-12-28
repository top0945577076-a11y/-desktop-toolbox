//go:build windows

package win

import "time"

// CopySelectionText 划词翻译：模拟 Ctrl+C 复制前台程序中选中的文字并返回，随后恢复原来的剪贴板文本。
func CopySelectionText() string {
	old, oldErr := ReadClipboardText()
	before, _, _ := pGetClipboardSequenceNumber.Call()
	// 先松开快捷键中可能仍按着的 Alt / Shift，避免变成 Ctrl+Alt+C
	for _, vk := range []uintptr{VK_MENU, 0x10 /*VK_SHIFT*/, 'T'} {
		pKeybdEvent.Call(vk, 0, 2 /*KEYEVENTF_KEYUP*/, 0)
	}
	time.Sleep(60 * time.Millisecond)
	pKeybdEvent.Call(VK_CONTROL, 0, 0, 0)
	pKeybdEvent.Call('C', 0, 0, 0)
	pKeybdEvent.Call('C', 0, 2, 0)
	pKeybdEvent.Call(VK_CONTROL, 0, 2, 0)
	var text string
	for i := 0; i < 15; i++ {
		time.Sleep(50 * time.Millisecond)
		if n, _, _ := pGetClipboardSequenceNumber.Call(); n != before {
			time.Sleep(30 * time.Millisecond)
			text, _ = ReadClipboardText()
			break
		}
	}
	if n, _, _ := pGetClipboardSequenceNumber.Call(); n != before && oldErr == nil {
		_ = SetClipboardText(old)
	}
	return text
}
