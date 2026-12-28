//go:build windows || darwin

package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/wailsapp/wails/v2/pkg/runtime"

	"desktoptoolbox/internal/aiengine"
	"desktoptoolbox/internal/chatapi"
)

// AI 问答：默认使用本地大模型（离线）。只有用户在“模型与 API Key”中选择了云端服务商并填写了自己的 API Key 时，
// 才会把对话发送到该服务商（OpenAI 兼容的 /chat/completions 接口，流式返回）。
// API Key 加密保存在本机：macOS 钥匙串 / Windows DPAPI（见 secret_*.go），配置文件中不含 Key。

// ChatProvider 服务商。
type ChatProvider struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	BaseURL   string `json:"baseURL"`
	Model     string `json:"model"`
	ModelHint string `json:"modelHint"`
	KeyURL    string `json:"keyURL"`
	Local     bool   `json:"local"`
}

// DefaultSystemPrompt 默认系统提示词。
const DefaultSystemPrompt = "你是一个乐于助人的中文助手，回答简洁清楚。"

var chatProviders = []ChatProvider{
	{ID: "local", Name: "本地模型（离线，默认）", Local: true, ModelHint: "使用“设置 → AI 模型”中选择的 Qwen3 模型"},
	{ID: "ark", Name: "火山方舟（豆包）", BaseURL: "https://ark.cn-beijing.volces.com/api/v3",
		ModelHint: "推理接入点 ID（ep-…）或模型 ID，如 doubao-seed-1-6-250615",
		KeyURL:    "https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey"},
	{ID: "deepseek", Name: "DeepSeek", BaseURL: "https://api.deepseek.com/v1", Model: "deepseek-chat",
		ModelHint: "deepseek-chat 或 deepseek-reasoner", KeyURL: "https://platform.deepseek.com/api_keys"},
	{ID: "qwen", Name: "通义千问", BaseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1", Model: "qwen-plus",
		ModelHint: "如 qwen-plus、qwen-max、qwen-turbo", KeyURL: "https://bailian.console.aliyun.com/?apiKey=1"},
	{ID: "kimi", Name: "Kimi", BaseURL: "https://api.moonshot.cn/v1", Model: "moonshot-v1-8k",
		ModelHint: "如 moonshot-v1-8k、kimi-k2 系列", KeyURL: "https://platform.moonshot.cn/console/api-keys"},
	{ID: "zhipu", Name: "智谱", BaseURL: "https://open.bigmodel.cn/api/paas/v4", Model: "glm-4-flash",
		ModelHint: "如 glm-4-flash、glm-4-plus", KeyURL: "https://open.bigmodel.cn/usercenter/apikeys"},
	{ID: "openai", Name: "OpenAI", BaseURL: "https://api.openai.com/v1", Model: "gpt-4o-mini",
		ModelHint: "如 gpt-4o-mini、gpt-4o", KeyURL: "https://platform.openai.com/api-keys"},
	{ID: "custom", Name: "自定义 OpenAI 兼容", ModelHint: "模型名称", KeyURL: ""},
}

func chatProvider(id string) (ChatProvider, bool) {
	for _, p := range chatProviders {
		if p.ID == id {
			return p, true
		}
	}
	return ChatProvider{}, false
}

// ChatProfile 每个服务商各自记住的模型与接口地址。
type ChatProfile struct {
	Model   string `json:"model"`
	BaseURL string `json:"baseURL"`
	HasKey  bool   `json:"hasKey"` // 仅用于返回给界面，不写入文件
}

// ChatConfig chat/config.json（不含 API Key）。
type ChatConfig struct {
	Provider string                 `json:"provider"`
	System   string                 `json:"system"`
	Profiles map[string]ChatProfile `json:"profiles"`
}

// ChatConfigView 返回给界面的配置。
type ChatConfigView struct {
	ChatConfig
	Providers     []ChatProvider `json:"providers"`
	DefaultSystem string         `json:"defaultSystem"`
}

// ChatSaveRequest 保存 / 测试的配置。APIKey 为空表示沿用已保存的 Key。
type ChatSaveRequest struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
	BaseURL  string `json:"baseURL"`
	System   string `json:"system"`
	APIKey   string `json:"apiKey"`
}

// ChatMessage 一条消息。
type ChatMessage struct {
	Role    string `json:"role"` // user | assistant
	Content string `json:"content"`
	Time    int64  `json:"time"`
	Model   string `json:"model,omitempty"` // 回答所用的服务商 / 模型（显示用）
	Error   bool   `json:"error,omitempty"`
}

// Conversation 一个对话。
type Conversation struct {
	ID       string        `json:"id"`
	Title    string        `json:"title"`
	Created  int64         `json:"created"`
	Updated  int64         `json:"updated"`
	Messages []ChatMessage `json:"messages"`
}

// ChatSummary 历史列表项。
type ChatSummary struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	Updated int64  `json:"updated"`
}

type chatState struct {
	mu      sync.Mutex
	running map[string]context.CancelFunc
}

func (a *App) chatDir() string { return filepath.Join(a.dataDir, "chat") }

func secretName(provider string) string { return "chat-apikey-" + provider }

func (a *App) loadChatConfig() ChatConfig {
	c := ChatConfig{Provider: "local", System: DefaultSystemPrompt, Profiles: map[string]ChatProfile{}}
	if b, err := os.ReadFile(filepath.Join(a.chatDir(), "config.json")); err == nil {
		_ = json.Unmarshal(b, &c)
	}
	if c.Profiles == nil {
		c.Profiles = map[string]ChatProfile{}
	}
	if _, ok := chatProvider(c.Provider); !ok {
		c.Provider = "local"
	}
	if strings.TrimSpace(c.System) == "" {
		c.System = DefaultSystemPrompt
	}
	return c
}

// ChatGetConfig 返回服务商列表与当前配置（只返回是否已保存 Key，不返回 Key 本身）。
func (a *App) ChatGetConfig() ChatConfigView {
	c := a.loadChatConfig()
	view := ChatConfigView{ChatConfig: c, Providers: chatProviders, DefaultSystem: DefaultSystemPrompt}
	view.Profiles = map[string]ChatProfile{}
	for _, p := range chatProviders {
		pr := c.Profiles[p.ID]
		if pr.BaseURL == "" {
			pr.BaseURL = p.BaseURL
		}
		if pr.Model == "" {
			pr.Model = p.Model
		}
		if !p.Local {
			k, _ := a.secretGet(secretName(p.ID))
			pr.HasKey = k != ""
		}
		view.Profiles[p.ID] = pr
	}
	return view
}

func normalizeBaseURL(u string) string { return chatapi.NormalizeBaseURL(u) }

func (a *App) validateChatReq(r *ChatSaveRequest) (ChatProvider, error) {
	p, ok := chatProvider(r.Provider)
	if !ok {
		return p, errors.New("未知的服务商")
	}
	r.Model = strings.TrimSpace(r.Model)
	r.BaseURL = normalizeBaseURL(r.BaseURL)
	r.APIKey = strings.TrimSpace(r.APIKey)
	if p.Local {
		return p, nil
	}
	if r.BaseURL == "" {
		return p, errors.New("请填写接口地址")
	}
	if !strings.HasPrefix(r.BaseURL, "https://") && !strings.HasPrefix(r.BaseURL, "http://") {
		return p, errors.New("接口地址应以 https:// 开头")
	}
	if r.Model == "" {
		return p, errors.New("请填写模型 / 接入点 ID")
	}
	return p, nil
}

// ChatSaveConfig 保存配置；APIKey 非空时加密保存（钥匙串 / DPAPI）。
func (a *App) ChatSaveConfig(r ChatSaveRequest) error {
	p, err := a.validateChatReq(&r)
	if err != nil {
		return err
	}
	if !p.Local {
		if r.APIKey != "" {
			if err := a.secretSet(secretName(p.ID), r.APIKey); err != nil {
				return fmt.Errorf("API Key 保存失败：%w", err)
			}
		} else if k, _ := a.secretGet(secretName(p.ID)); k == "" {
			return errors.New("请填写 API Key")
		}
	}
	c := a.loadChatConfig()
	c.Provider = p.ID
	c.System = strings.TrimSpace(r.System)
	if c.System == "" {
		c.System = DefaultSystemPrompt
	}
	if !p.Local {
		c.Profiles[p.ID] = ChatProfile{Model: r.Model, BaseURL: r.BaseURL}
	}
	if err := os.MkdirAll(a.chatDir(), 0o755); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(c, "", "  ")
	return os.WriteFile(filepath.Join(a.chatDir(), "config.json"), b, 0o644)
}

// ChatClearKey 删除某服务商已保存的 API Key。
func (a *App) ChatClearKey(provider string) error {
	return a.secretDelete(secretName(provider))
}

// ChatTest 测试连接：用当前填写的配置发送一句“你好”。返回模型的回答（截断）。
func (a *App) ChatTest(r ChatSaveRequest) (string, error) {
	p, err := a.validateChatReq(&r)
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	msgs := []ChatMessage{{Role: "user", Content: "你好，请用一句话介绍你自己。"}}
	var out string
	if p.Local {
		out, err = a.chatLocal(ctx, "", r.System, msgs, nil)
	} else {
		key := r.APIKey
		if key == "" {
			key, _ = a.secretGet(secretName(p.ID))
		}
		if key == "" {
			return "", errors.New("请填写 API Key")
		}
		out, err = chatCloud(ctx, r.BaseURL, key, r.Model, r.System, msgs, nil)
	}
	if err != nil {
		return "", err
	}
	out = strings.TrimSpace(out)
	if utf8.RuneCountInString(out) > 120 {
		out = string([]rune(out)[:120]) + "…"
	}
	return out, nil
}

// ---------------------------------------------------------------- 对话存储

func (a *App) convPath(id string) (string, error) {
	if id == "" || strings.ContainsAny(id, `/\.:`) {
		return "", errors.New("无效的对话")
	}
	return filepath.Join(a.chatDir(), "conversations", id+".json"), nil
}

func (a *App) loadConv(id string) (*Conversation, error) {
	p, err := a.convPath(id)
	if err != nil {
		return nil, err
	}
	b, err := os.ReadFile(p)
	if err != nil {
		return nil, errors.New("对话不存在或已删除")
	}
	var c Conversation
	if err := json.Unmarshal(b, &c); err != nil {
		return nil, err
	}
	return &c, nil
}

func (a *App) saveConv(c *Conversation) error {
	p, err := a.convPath(c.ID)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(c, "", " ")
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}

// ChatList 历史对话（最近更新的在前）。
func (a *App) ChatList() []ChatSummary {
	dir := filepath.Join(a.chatDir(), "conversations")
	ents, _ := os.ReadDir(dir)
	out := []ChatSummary{}
	for _, e := range ents {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		c, err := a.loadConv(strings.TrimSuffix(e.Name(), ".json"))
		if err != nil {
			continue
		}
		out = append(out, ChatSummary{ID: c.ID, Title: c.Title, Updated: c.Updated})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Updated > out[j].Updated })
	return out
}

// ChatLoad 读取一个对话。
func (a *App) ChatLoad(id string) (*Conversation, error) { return a.loadConv(id) }

// ChatDelete 删除对话。
func (a *App) ChatDelete(id string) error {
	a.ChatStop(id)
	p, err := a.convPath(id)
	if err != nil {
		return err
	}
	if err := os.Remove(p); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

func newConvID() string {
	b := make([]byte, 3)
	_, _ = rand.Read(b)
	return time.Now().Format("20060102-150405") + "-" + hex.EncodeToString(b)
}

func titleFrom(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	r := []rune(s)
	if len(r) > 24 {
		return string(r[:24]) + "…"
	}
	if s == "" {
		return "新对话"
	}
	return s
}

// ChatSend 发送一条消息（id 为空时新建对话），立即返回对话 ID；回答通过 chat:delta / chat:done 事件流式推送。
func (a *App) ChatSend(id, text string) (string, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return id, errors.New("请输入问题")
	}
	var c *Conversation
	now := time.Now().UnixMilli()
	if id != "" {
		var err error
		if c, err = a.loadConv(id); err != nil {
			return id, err
		}
	} else {
		c = &Conversation{ID: newConvID(), Title: titleFrom(text), Created: now}
	}
	a.chat.mu.Lock()
	if a.chat.running == nil {
		a.chat.running = map[string]context.CancelFunc{}
	}
	if a.chat.running[c.ID] != nil {
		a.chat.mu.Unlock()
		return c.ID, errors.New("上一个回答还没有结束")
	}
	ctx, cancel := context.WithCancel(context.Background())
	a.chat.running[c.ID] = cancel
	a.chat.mu.Unlock()

	c.Messages = append(c.Messages, ChatMessage{Role: "user", Content: text, Time: now})
	c.Updated = now
	if err := a.saveConv(c); err != nil {
		a.chatFinish(c.ID)
		return c.ID, err
	}
	go a.chatAnswer(ctx, c)
	return c.ID, nil
}

func (a *App) chatFinish(id string) {
	a.chat.mu.Lock()
	if f := a.chat.running[id]; f != nil {
		f()
	}
	delete(a.chat.running, id)
	a.chat.mu.Unlock()
}

// ChatStop 停止生成。
func (a *App) ChatStop(id string) {
	a.chat.mu.Lock()
	f := a.chat.running[id]
	a.chat.mu.Unlock()
	if f != nil {
		f()
	}
}

func (a *App) chatAnswer(ctx context.Context, c *Conversation) {
	defer a.chatFinish(c.ID)
	cfg := a.loadChatConfig()
	p, _ := chatProvider(cfg.Provider)
	label := p.Name
	var last time.Time
	emit := func(s string) {
		if time.Since(last) > 60*time.Millisecond {
			last = time.Now()
			runtime.EventsEmit(a.ctx, "chat:delta", map[string]any{"id": c.ID, "text": s})
		}
	}
	var out string
	var err error
	if p.Local {
		llm := a.currentLLM()
		label = "本地模型 · " + llmLabel(llm)
		if miss := a.AIMissing("chat"); len(miss) > 0 {
			err = errors.New("本地大模型还没有下载：请到“设置 → AI 模型”下载，或在“模型与 API Key”中改用云端服务商")
		} else {
			out, err = a.chatLocal(ctx, llm, cfg.System, c.Messages, emit)
		}
	} else {
		pr := cfg.Profiles[p.ID]
		if pr.BaseURL == "" {
			pr.BaseURL = p.BaseURL
		}
		if pr.Model == "" {
			pr.Model = p.Model
		}
		label = p.Name + " · " + pr.Model
		key, kerr := a.secretGet(secretName(p.ID))
		switch {
		case kerr != nil:
			err = fmt.Errorf("读取 API Key 失败：%v", kerr)
		case key == "":
			err = errors.New("还没有填写 API Key，请点右上角“模型与 API Key”设置")
		default:
			out, err = chatCloud(ctx, pr.BaseURL, key, pr.Model, cfg.System, c.Messages, emit)
		}
	}
	stopped := ctx.Err() != nil
	msg := ChatMessage{Role: "assistant", Content: out, Time: time.Now().UnixMilli(), Model: label}
	errText := ""
	if err != nil && !stopped {
		errText = err.Error()
		if out == "" {
			msg.Content = errText
			msg.Error = true
		}
	}
	if stopped && out == "" {
		msg.Content = "（已停止）"
		msg.Error = true
	}
	c.Messages = append(c.Messages, msg)
	c.Updated = msg.Time
	_ = a.saveConv(c)
	runtime.EventsEmit(a.ctx, "chat:done", map[string]any{"id": c.ID, "text": msg.Content, "error": errText,
		"stopped": stopped, "model": label, "isError": msg.Error})
}

func llmLabel(id string) string {
	return map[string]string{"llm-8b": "Qwen3-8B", "llm-4b": "Qwen3-4B", "llm-1.7b": "Qwen3-1.7B", "llm-0.6b": "Qwen3-0.6B"}[id]
}

// chatLocal 本地大模型（AI 引擎的 chat 命令）。
func (a *App) chatLocal(ctx context.Context, llm, system string, msgs []ChatMessage, emit func(string)) (string, error) {
	a.aiInit()
	if llm == "" {
		llm = a.currentLLM()
	}
	if miss := a.AIMissing("chat"); len(miss) > 0 {
		return "", errors.New("本地大模型还没有下载：请到“设置 → AI 模型”下载")
	}
	hist := make([]map[string]string, 0, len(msgs))
	for _, m := range msgs {
		if m.Error {
			continue
		}
		hist = append(hist, map[string]string{"role": m.Role, "content": m.Content})
	}
	res, err := a.ai.vision.Call(ctx, "chat", map[string]any{"messages": hist, "system": system, "model": llm},
		func(ev aiengine.Event) {
			if ev.Event == "partial" && emit != nil {
				var d struct{ Text string }
				if json.Unmarshal(ev.Data, &d) == nil {
					emit(d.Text)
				}
			}
		})
	if err != nil {
		return "", err
	}
	var d struct{ Text string }
	_ = json.Unmarshal(res, &d)
	return d.Text, nil
}

// chatCloud 云端服务商（OpenAI 兼容接口）。
func chatCloud(ctx context.Context, baseURL, key, model, system string, msgs []ChatMessage, emit func(string)) (string, error) {
	if strings.TrimSpace(system) == "" {
		system = DefaultSystemPrompt
	}
	list := []chatapi.Message{{Role: "system", Content: system}}
	for _, m := range msgs {
		if m.Error {
			continue
		}
		list = append(list, chatapi.Message{Role: m.Role, Content: m.Content})
	}
	return chatapi.Stream(ctx, baseURL, key, model, list, emit)
}

func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n]) + "…"
	}
	return s
}
