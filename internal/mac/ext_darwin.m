//go:build darwin && cgo

// 花菜桌面工具箱 macOS 原生层（v0.2 新增）：
//   · 截图后的悬浮工具栏（保存到桌面 / 识字 / 翻译 / 改写）与轻提示（HUD）
//   · 划词翻译：全局鼠标监听 + 辅助功能（AX）读取选中文字 → “译”按钮 → 翻译小窗
//   · 钥匙串（Keychain）保存 AI 问答的 API Key
// 使用 ARC；AppKit 操作都在主线程执行。

#import <Cocoa/Cocoa.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Security/Security.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include "native.h"
#include "_cgo_export.h"

static void exMainAsync(dispatch_block_t b) { dispatch_async(dispatch_get_main_queue(), b); }

static void exMainSync(dispatch_block_t b) {
    if ([NSThread isMainThread]) {
        b();
    } else {
        dispatch_sync(dispatch_get_main_queue(), b);
    }
}

static NSString *exStr(const char *s) {
    if (s == NULL) return @"";
    NSString *r = [NSString stringWithUTF8String:s];
    return r ? r : @"";
}

static char *exDup(NSString *s) {
    if (s == nil) return NULL;
    const char *u = [s UTF8String];
    return u ? strdup(u) : NULL;
}

static NSScreen *exScreenAt(NSPoint p) {
    for (NSScreen *s in [NSScreen screens]) {
        if (NSMouseInRect(p, s.frame, NO)) return s;
    }
    return [NSScreen mainScreen];
}

// 把窗口放到 p 附近（Cocoa 全局坐标，原点在主屏左下角），并保证完全在屏幕可见区域内。
static void exPlaceNear(NSWindow *w, NSPoint p, CGFloat dx, CGFloat dy) {
    NSRect vf = exScreenAt(p).visibleFrame;
    NSSize sz = w.frame.size;
    CGFloat x = p.x + dx, y = p.y + dy;
    if (x + sz.width > NSMaxX(vf) - 4) x = NSMaxX(vf) - sz.width - 4;
    if (x < NSMinX(vf) + 4) x = NSMinX(vf) + 4;
    if (y < NSMinY(vf) + 4) y = p.y + 24; // 下方放不下时放到鼠标上方
    if (y + sz.height > NSMaxY(vf) - 4) y = NSMaxY(vf) - sz.height - 4;
    [w setFrameOrigin:NSMakePoint(round(x), round(y))];
}

static NSPanel *exMakePanel(NSRect fr, BOOL titled) {
    NSWindowStyleMask style = NSWindowStyleMaskNonactivatingPanel;
    if (titled) {
        style |= NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable |
                 NSWindowStyleMaskUtilityWindow;
    } else {
        style |= NSWindowStyleMaskBorderless;
    }
    NSPanel *p = [[NSPanel alloc] initWithContentRect:fr styleMask:style backing:NSBackingStoreBuffered defer:NO];
    p.releasedWhenClosed = NO;
    p.hidesOnDeactivate = NO;
    p.level = NSStatusWindowLevel;
    p.floatingPanel = YES;
    p.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
    if (!titled) {
        p.opaque = NO;
        p.backgroundColor = [NSColor clearColor];
        p.hasShadow = YES;
    }
    return p;
}

// ------------------------------------------------------------------ 按钮回调目标

@interface DTExTarget : NSObject
- (void)barClicked:(id)sender;
- (void)selClicked:(id)sender;
- (void)popupCopy:(id)sender;
- (void)popupAction:(id)sender;
- (void)popupClose:(id)sender;
@end

static DTExTarget *exTarget = nil;
static DTExTarget *exGetTarget(void) {
    if (exTarget == nil) exTarget = [[DTExTarget alloc] init];
    return exTarget;
}

// ------------------------------------------------------------------ 轻提示（HUD）

static NSPanel *exHud = nil;
static NSTextField *exHudLabel = nil;
static NSInteger exHudSeq = 0;

void dtShowHUD(const char *text) {
    NSString *t = exStr(text);
    exMainAsync(^{
        if (exHud == nil) {
            NSRect fr = NSMakeRect(0, 0, 260, 44);
            exHud = exMakePanel(fr, NO);
            exHud.ignoresMouseEvents = YES;
            NSView *bg = [[NSView alloc] initWithFrame:fr];
            bg.wantsLayer = YES;
            bg.layer.backgroundColor = [[NSColor colorWithCalibratedWhite:0.12 alpha:0.9] CGColor];
            bg.layer.cornerRadius = 10;
            exHudLabel = [NSTextField labelWithString:@""];
            exHudLabel.textColor = [NSColor whiteColor];
            exHudLabel.font = [NSFont systemFontOfSize:13 weight:NSFontWeightMedium];
            exHudLabel.alignment = NSTextAlignmentCenter;
            exHudLabel.lineBreakMode = NSLineBreakByTruncatingMiddle;
            exHudLabel.frame = NSMakeRect(12, 12, fr.size.width - 24, 20);
            [bg addSubview:exHudLabel];
            exHud.contentView = bg;
        }
        exHudLabel.stringValue = t;
        NSSize need = [exHudLabel.attributedStringValue size];
        CGFloat w = MIN(560, MAX(160, ceil(need.width) + 40));
        [exHud setContentSize:NSMakeSize(w, 44)];
        exHudLabel.frame = NSMakeRect(12, 12, w - 24, 20);
        NSPoint m = [NSEvent mouseLocation];
        NSRect vf = exScreenAt(m).visibleFrame;
        [exHud setFrameOrigin:NSMakePoint(round(NSMidX(vf) - w / 2), round(NSMinY(vf) + vf.size.height * 0.18))];
        exHud.alphaValue = 1;
        [exHud orderFrontRegardless];
        NSInteger seq = ++exHudSeq;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.8 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
            if (seq == exHudSeq) [exHud orderOut:nil];
        });
    });
}

// ------------------------------------------------------------------ 截图悬浮工具栏

static NSPanel *exBar = nil;
static NSInteger exBarSeq = 0;
static id exBarMonitor = nil;

static void exHideBar(void) {
    exBarSeq++;
    if (exBar != nil) [exBar orderOut:nil];
    if (exBarMonitor != nil) {
        [NSEvent removeMonitor:exBarMonitor];
        exBarMonitor = nil;
    }
}

void dtHideActionBar(void) {
    exMainAsync(^{ exHideBar(); });
}

// labels 以 \n 分隔；点击第 i 个按钮回调 dtGoActionBar(i)，点“✕”或 20 秒无操作回调 -1。
void dtShowActionBar(const char *labels) {
    NSArray<NSString *> *items = [exStr(labels) componentsSeparatedByString:@"\n"];
    exMainAsync(^{
        exHideBar();
        NSInteger seq = exBarSeq;
        CGFloat x = 8, h = 40;
        NSView *bg = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 100, h)];
        bg.wantsLayer = YES;
        bg.layer.backgroundColor = [[NSColor colorWithCalibratedWhite:0.98 alpha:0.97] CGColor];
        bg.layer.cornerRadius = 10;
        bg.layer.borderWidth = 0.5;
        bg.layer.borderColor = [[NSColor colorWithCalibratedWhite:0 alpha:0.18] CGColor];
        for (NSUInteger i = 0; i <= items.count; i++) {
            BOOL close = (i == items.count);
            NSString *title = close ? @"✕" : items[i];
            NSButton *b = [NSButton buttonWithTitle:title target:exGetTarget() action:@selector(barClicked:)];
            b.bezelStyle = NSBezelStyleRounded;
            b.tag = close ? -1 : (NSInteger)i;
            b.font = [NSFont systemFontOfSize:13];
            if (i == 1) b.keyEquivalent = @"\r"; // “识字”为默认按钮（蓝色）
            [b sizeToFit];
            NSRect bf = b.frame;
            bf.origin = NSMakePoint(x, round((h - bf.size.height) / 2));
            if (close) bf.size.width = 34;
            b.frame = bf;
            [bg addSubview:b];
            x += bf.size.width + 4;
        }
        NSRect fr = NSMakeRect(0, 0, x + 4, h);
        bg.frame = fr;
        exBar = exMakePanel(fr, NO);
        exBar.contentView = bg;
        exPlaceNear(exBar, [NSEvent mouseLocation], -fr.size.width / 2, -h - 18);
        [exBar orderFrontRegardless];
        // 点击其他程序（工具栏外）时收起
        exBarMonitor = [NSEvent addGlobalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown | NSEventMaskRightMouseDown
                                                              handler:^(NSEvent *e) {
                                                                  exHideBar();
                                                              }];
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(20 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
            if (seq == exBarSeq) exHideBar();
        });
    });
}

// ------------------------------------------------------------------ 辅助功能（AX）与选中文字

int dtAXTrusted(int prompt) {
    if (prompt) {
        NSDictionary *opts = @{(__bridge NSString *)kAXTrustedCheckOptionPrompt : @YES};
        return AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)opts) ? 1 : 0;
    }
    return AXIsProcessTrusted() ? 1 : 0;
}

static BOOL exFrontIsSelf(void) {
    NSRunningApplication *f = [[NSWorkspace sharedWorkspace] frontmostApplication];
    return f != nil && f.processIdentifier == [[NSProcessInfo processInfo] processIdentifier];
}

static NSString *exAXSelectedText(void) {
    if (!AXIsProcessTrusted()) return nil;
    AXUIElementRef sys = AXUIElementCreateSystemWide();
    if (sys == NULL) return nil;
    AXUIElementSetMessagingTimeout(sys, 0.3);
    CFTypeRef focused = NULL;
    NSString *r = nil;
    if (AXUIElementCopyAttributeValue(sys, kAXFocusedUIElementAttribute, &focused) == kAXErrorSuccess && focused != NULL) {
        AXUIElementSetMessagingTimeout((AXUIElementRef)focused, 0.3);
        CFTypeRef sel = NULL;
        if (AXUIElementCopyAttributeValue((AXUIElementRef)focused, kAXSelectedTextAttribute, &sel) == kAXErrorSuccess &&
            sel != NULL) {
            if (CFGetTypeID(sel) == CFStringGetTypeID()) r = [(__bridge NSString *)sel copy];
            CFRelease(sel);
        }
        CFRelease(focused);
    }
    CFRelease(sys);
    return r;
}

// 返回当前选中文字（调用者 free）；没有或无权限时返回 NULL。
char *dtSelectedText(void) {
    __block NSString *s = nil;
    exMainSync(^{ s = exAXSelectedText(); });
    NSString *t = [s stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if (t.length == 0) return NULL;
    return exDup(s);
}

// 模拟 ⌘C（需要辅助功能权限）。用于读不到 AX 选中文字的程序（部分网页 / Electron 程序）。
void dtPostCopy(void) {
    CGEventSourceRef src = CGEventSourceCreate(kCGEventSourceStateCombinedSessionState);
    CGEventRef d = CGEventCreateKeyboardEvent(src, (CGKeyCode)8, true); // kVK_ANSI_C
    CGEventRef u = CGEventCreateKeyboardEvent(src, (CGKeyCode)8, false);
    CGEventSetFlags(d, kCGEventFlagMaskCommand);
    CGEventSetFlags(u, kCGEventFlagMaskCommand);
    CGEventPost(kCGAnnotatedSessionEventTap, d);
    CGEventPost(kCGAnnotatedSessionEventTap, u);
    CFRelease(d);
    CFRelease(u);
    if (src) CFRelease(src);
}

void dtMouseLocation(double *x, double *y) {
    __block NSPoint p;
    exMainSync(^{ p = [NSEvent mouseLocation]; });
    *x = p.x;
    *y = p.y;
}

// ------------------------------------------------------------------ 划词：“译”按钮

static id exSelMonitor = nil;
static NSPoint exDownPt;
static NSPanel *exSelBtn = nil;
static NSString *exSelText = nil;
static NSPoint exSelPt;
static NSInteger exSelSeq = 0;

static void exHideSelBtn(void) {
    exSelSeq++;
    if (exSelBtn != nil) [exSelBtn orderOut:nil];
}

static void exShowSelBtn(NSPoint at, NSString *text) {
    if (exSelBtn == nil) {
        NSRect fr = NSMakeRect(0, 0, 30, 30);
        exSelBtn = exMakePanel(fr, NO);
        NSButton *b = [NSButton buttonWithTitle:@"译" target:exGetTarget() action:@selector(selClicked:)];
        b.bordered = NO;
        b.wantsLayer = YES;
        b.layer.backgroundColor = [[NSColor colorWithCalibratedRed:0.0 green:0.48 blue:1.0 alpha:1.0] CGColor];
        b.layer.cornerRadius = 8;
        b.frame = fr;
        b.toolTip = @"翻译选中的文字（花菜桌面工具箱）";
        NSMutableParagraphStyle *ps = [[NSMutableParagraphStyle alloc] init];
        ps.alignment = NSTextAlignmentCenter;
        b.attributedTitle = [[NSAttributedString alloc]
            initWithString:@"译"
                attributes:@{NSForegroundColorAttributeName : [NSColor whiteColor],
                             NSFontAttributeName : [NSFont systemFontOfSize:15 weight:NSFontWeightSemibold],
                             NSParagraphStyleAttributeName : ps}];
        exSelBtn.contentView = b;
    }
    exSelText = text;
    exSelPt = at;
    exPlaceNear(exSelBtn, at, 10, -40);
    [exSelBtn orderFrontRegardless];
    NSInteger seq = ++exSelSeq;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(5 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        if (seq == exSelSeq) exHideSelBtn();
    });
}

// 开启 / 关闭划词监听。只在其他程序中拖动选择或双击后检查选中文字（需要辅助功能权限，否则不显示按钮）。
void dtSelMonitor(int on) {
    exMainAsync(^{
        if (!on) {
            if (exSelMonitor != nil) [NSEvent removeMonitor:exSelMonitor];
            exSelMonitor = nil;
            exHideSelBtn();
            return;
        }
        if (exSelMonitor != nil) return;
        exSelMonitor = [NSEvent
            addGlobalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown | NSEventMaskLeftMouseUp
                                          handler:^(NSEvent *e) {
                                              NSPoint p = [NSEvent mouseLocation];
                                              if (e.type == NSEventTypeLeftMouseDown) {
                                                  exDownPt = p;
                                                  exHideSelBtn();
                                                  return;
                                              }
                                              double d = hypot(p.x - exDownPt.x, p.y - exDownPt.y);
                                              if (d < 6 && e.clickCount < 2) return;
                                              if (!AXIsProcessTrusted()) return;
                                              NSInteger seq = ++exSelSeq;
                                              dispatch_after(
                                                  dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.15 * NSEC_PER_SEC)),
                                                  dispatch_get_main_queue(), ^{
                                                      if (seq != exSelSeq || exFrontIsSelf()) return;
                                                      NSString *t = exAXSelectedText();
                                                      NSString *tt = [t stringByTrimmingCharactersInSet:
                                                                            [NSCharacterSet whitespaceAndNewlineCharacterSet]];
                                                      if (tt.length == 0 || tt.length > 5000) return;
                                                      exShowSelBtn(p, t);
                                                  });
                                          }];
    });
}

// ------------------------------------------------------------------ 翻译小窗

@interface DTPopupPanel : NSPanel
@end
@implementation DTPopupPanel
- (BOOL)canBecomeKeyWindow {
    return YES;
}
- (void)cancelOperation:(id)sender {
    [self orderOut:nil];
}
@end

static DTPopupPanel *exPop = nil;
static NSTextField *exPopSrc = nil;
static NSTextView *exPopText = nil;
static NSTextField *exPopStatus = nil;
static NSButton *exPopAction = nil;

static void exBuildPopup(void) {
    NSRect fr = NSMakeRect(0, 0, 440, 250);
    exPop = [[DTPopupPanel alloc]
        initWithContentRect:fr
                  styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable |
                            NSWindowStyleMaskUtilityWindow | NSWindowStyleMaskNonactivatingPanel
                    backing:NSBackingStoreBuffered
                      defer:NO];
    exPop.releasedWhenClosed = NO;
    exPop.hidesOnDeactivate = NO;
    exPop.level = NSFloatingWindowLevel;
    exPop.floatingPanel = YES;
    exPop.becomesKeyOnlyIfNeeded = NO;
    exPop.minSize = NSMakeSize(300, 180);
    exPop.title = @"划词翻译";
    exPop.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
    NSView *cv = exPop.contentView;

    exPopSrc = [NSTextField wrappingLabelWithString:@""];
    exPopSrc.textColor = [NSColor secondaryLabelColor];
    exPopSrc.font = [NSFont systemFontOfSize:12];
    exPopSrc.maximumNumberOfLines = 2;
    exPopSrc.lineBreakMode = NSLineBreakByTruncatingTail;
    exPopSrc.translatesAutoresizingMaskIntoConstraints = NO;
    [cv addSubview:exPopSrc];

    NSScrollView *sv = [[NSScrollView alloc] initWithFrame:NSMakeRect(0, 0, 400, 140)];
    sv.hasVerticalScroller = YES;
    sv.borderType = NSNoBorder;
    sv.drawsBackground = NO;
    sv.translatesAutoresizingMaskIntoConstraints = NO;
    exPopText = [[NSTextView alloc] initWithFrame:NSMakeRect(0, 0, 400, 140)];
    exPopText.editable = NO;
    exPopText.selectable = YES;
    exPopText.richText = NO;
    exPopText.drawsBackground = NO;
    exPopText.font = [NSFont systemFontOfSize:15];
    exPopText.textContainerInset = NSMakeSize(0, 4);
    exPopText.verticallyResizable = YES;
    exPopText.horizontallyResizable = NO;
    exPopText.autoresizingMask = NSViewWidthSizable;
    exPopText.textContainer.widthTracksTextView = YES;
    sv.documentView = exPopText;
    [cv addSubview:sv];

    exPopStatus = [NSTextField labelWithString:@""];
    exPopStatus.textColor = [NSColor secondaryLabelColor];
    exPopStatus.font = [NSFont systemFontOfSize:11];
    exPopStatus.translatesAutoresizingMaskIntoConstraints = NO;
    [cv addSubview:exPopStatus];

    NSButton *copy = [NSButton buttonWithTitle:@"复制译文" target:exGetTarget() action:@selector(popupCopy:)];
    copy.translatesAutoresizingMaskIntoConstraints = NO;
    [cv addSubview:copy];
    exPopAction = [NSButton buttonWithTitle:@"打开设置" target:exGetTarget() action:@selector(popupAction:)];
    exPopAction.translatesAutoresizingMaskIntoConstraints = NO;
    exPopAction.hidden = YES;
    [cv addSubview:exPopAction];
    NSButton *close = [NSButton buttonWithTitle:@"关闭" target:exGetTarget() action:@selector(popupClose:)];
    close.translatesAutoresizingMaskIntoConstraints = NO;
    close.keyEquivalent = @"\033";
    [cv addSubview:close];

    NSDictionary *v = NSDictionaryOfVariableBindings(exPopSrc, sv, exPopStatus, copy, close);
    [cv addConstraints:[NSLayoutConstraint constraintsWithVisualFormat:@"H:|-14-[exPopSrc]-14-|" options:0 metrics:nil views:v]];
    [cv addConstraints:[NSLayoutConstraint constraintsWithVisualFormat:@"H:|-14-[sv]-14-|" options:0 metrics:nil views:v]];
    [cv addConstraints:[NSLayoutConstraint constraintsWithVisualFormat:@"V:|-10-[exPopSrc]-6-[sv]-8-[copy]-10-|"
                                                               options:0
                                                               metrics:nil
                                                                 views:v]];
    [cv addConstraints:[NSLayoutConstraint constraintsWithVisualFormat:@"H:|-14-[exPopStatus]-(>=8)-[copy]-6-[close]-14-|"
                                                               options:NSLayoutFormatAlignAllCenterY
                                                               metrics:nil
                                                                 views:v]];
    [cv addConstraint:[NSLayoutConstraint constraintWithItem:exPopAction attribute:NSLayoutAttributeCenterY
                                                   relatedBy:NSLayoutRelationEqual toItem:copy
                                                   attribute:NSLayoutAttributeCenterY multiplier:1 constant:0]];
    [cv addConstraint:[NSLayoutConstraint constraintWithItem:exPopAction attribute:NSLayoutAttributeTrailing
                                                   relatedBy:NSLayoutRelationEqual toItem:copy
                                                   attribute:NSLayoutAttributeLeading multiplier:1 constant:-6]];
}

// 在 (x, y)（Cocoa 全局坐标）附近显示翻译小窗；src 为原文。
void dtShowTransPopup(double x, double y, const char *src) {
    NSString *s = exStr(src);
    exMainAsync(^{
        if (exPop == nil) exBuildPopup();
        exHideSelBtn();
        exPopSrc.stringValue = [s stringByReplacingOccurrencesOfString:@"\n" withString:@" "];
        exPopText.string = @"";
        exPopStatus.stringValue = @"正在翻译…";
        exPopAction.hidden = YES;
        if (!exPop.visible) exPlaceNear(exPop, NSMakePoint(x, y), 8, -exPop.frame.size.height - 16);
        [exPop orderFrontRegardless];
        [exPop makeKeyWindow];
    });
}

// 更新译文；status 为状态行（如“本地模型 · 英→中”）；action 非空时显示一个额外按钮（如“打开设置”）。
void dtSetTransPopup(const char *text, const char *status, const char *action) {
    NSString *t = exStr(text), *st = exStr(status), *ac = exStr(action);
    exMainAsync(^{
        if (exPop == nil) return;
        if (![exPopText.string isEqualToString:t]) {
            exPopText.string = t;
            [exPopText scrollToEndOfDocument:nil];
        }
        exPopStatus.stringValue = st;
        exPopAction.hidden = ac.length == 0;
        if (ac.length) exPopAction.title = ac;
    });
}

void dtHideTransPopup(void) {
    exMainAsync(^{
        if (exPop != nil) [exPop orderOut:nil];
    });
}

@implementation DTExTarget
- (void)barClicked:(id)sender {
    NSInteger tag = [(NSButton *)sender tag];
    exHideBar();
    dtGoActionBar((int)tag);
}
- (void)selClicked:(id)sender {
    NSString *t = exSelText;
    NSPoint p = exSelPt;
    exHideSelBtn();
    if (t.length == 0) return;
    char *c = exDup(t);
    dtGoSelTranslate(c, p.x, p.y);
    free(c);
}
- (void)popupCopy:(id)sender {
    NSString *t = exPopText.string;
    if (t.length == 0) return;
    NSPasteboard *pb = [NSPasteboard generalPasteboard];
    [pb clearContents];
    [pb setString:t forType:NSPasteboardTypeString];
    exPopStatus.stringValue = @"已复制";
}
- (void)popupAction:(id)sender {
    [exPop orderOut:nil];
    dtGoPopupAction();
}
- (void)popupClose:(id)sender {
    [exPop orderOut:nil];
    dtGoPopupClosed();
}
@end

// ------------------------------------------------------------------ 钥匙串（Keychain）

static NSMutableDictionary *exKCQuery(const char *service, const char *account) {
    return [@{(__bridge id)kSecClass : (__bridge id)kSecClassGenericPassword,
              (__bridge id)kSecAttrService : exStr(service),
              (__bridge id)kSecAttrAccount : exStr(account)} mutableCopy];
}

// 保存（已存在则更新）。返回 OSStatus，0 为成功。
int dtKeychainSet(const char *service, const char *account, const void *data, int len) {
    NSData *d = [NSData dataWithBytes:data length:(NSUInteger)len];
    NSMutableDictionary *q = exKCQuery(service, account);
    OSStatus st = SecItemUpdate((__bridge CFDictionaryRef)q, (__bridge CFDictionaryRef) @{(__bridge id)kSecValueData : d});
    if (st == errSecItemNotFound) {
        q[(__bridge id)kSecValueData] = d;
        q[(__bridge id)kSecAttrLabel] = [NSString stringWithFormat:@"花菜桌面工具箱：%@", exStr(account)];
        st = SecItemAdd((__bridge CFDictionaryRef)q, NULL);
    }
    return (int)st;
}

// 读取：成功返回 0，*out 需 free；不存在返回 errSecItemNotFound（-25300）。
int dtKeychainGet(const char *service, const char *account, void **out, int *outLen) {
    *out = NULL;
    *outLen = 0;
    NSMutableDictionary *q = exKCQuery(service, account);
    q[(__bridge id)kSecReturnData] = @YES;
    q[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;
    CFTypeRef res = NULL;
    OSStatus st = SecItemCopyMatching((__bridge CFDictionaryRef)q, &res);
    if (st != errSecSuccess || res == NULL) return (int)st;
    NSData *d = (__bridge_transfer NSData *)res;
    *outLen = (int)d.length;
    *out = malloc(d.length > 0 ? d.length : 1);
    memcpy(*out, d.bytes, d.length);
    return 0;
}

int dtKeychainDelete(const char *service, const char *account) {
    OSStatus st = SecItemDelete((__bridge CFDictionaryRef)exKCQuery(service, account));
    return st == errSecItemNotFound ? 0 : (int)st;
}
