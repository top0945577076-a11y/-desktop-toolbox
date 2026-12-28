// Package chatapi 调用 OpenAI 兼容的 /chat/completions 接口（流式 SSE），供“AI 问答”的云端服务商使用。
package chatapi

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"time"
)

// Message 一条对话消息。
type Message struct {
	Role    string // system | user | assistant
	Content string
}

// NormalizeBaseURL 去掉末尾的 / 与 /chat/completions。
func NormalizeBaseURL(u string) string {
	u = strings.TrimSpace(u)
	u = strings.TrimRight(u, "/")
	u = strings.TrimSuffix(u, "/chat/completions")
	return u
}

var client = func() *http.Client {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.ResponseHeaderTimeout = 90 * time.Second
	tr.DialContext = (&net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}).DialContext
	return &http.Client{Transport: tr}
}()

// Stream 调用 OpenAI 兼容接口（流式）。emit 收到目前为止的完整回答。msgs 第一条可以是 system。
func Stream(ctx context.Context, baseURL, key, model string, msgs []Message, emit func(string)) (string, error) {
	body := map[string]any{"model": model, "stream": true}
	list := []map[string]string{}
	for _, m := range msgs {
		if strings.TrimSpace(m.Content) == "" {
			continue
		}
		list = append(list, map[string]string{"role": m.Role, "content": m.Content})
	}
	body["messages"] = list
	b, _ := json.Marshal(body)
	req, err := http.NewRequestWithContext(ctx, "POST", NormalizeBaseURL(baseURL)+"/chat/completions", bytes.NewReader(b))
	if err != nil {
		return "", fmt.Errorf("接口地址无效：%v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("Authorization", "Bearer "+key)
	resp, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		return "", fmt.Errorf("无法连接服务商（请检查网络和接口地址）：%v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return "", cloudError(resp.StatusCode, raw)
	}
	ct := resp.Header.Get("Content-Type")
	if strings.Contains(ct, "application/json") {
		// 个别接口忽略 stream 参数，直接返回完整 JSON
		var d struct {
			Choices []struct {
				Message struct {
					Content string `json:"content"`
				} `json:"message"`
			} `json:"choices"`
		}
		raw, _ := io.ReadAll(resp.Body)
		if json.Unmarshal(raw, &d) != nil || len(d.Choices) == 0 {
			return "", fmt.Errorf("服务商返回了无法识别的内容：%s", truncate(string(raw), 200))
		}
		if emit != nil {
			emit(d.Choices[0].Message.Content)
		}
		return d.Choices[0].Message.Content, nil
	}
	var sb strings.Builder
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 64<<10), 4<<20)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "[DONE]" {
			break
		}
		var ev struct {
			Choices []struct {
				Delta struct {
					Content string `json:"content"`
				} `json:"delta"`
			} `json:"choices"`
			Error *struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal([]byte(data), &ev) != nil {
			continue
		}
		if ev.Error != nil && ev.Error.Message != "" {
			return sb.String(), errors.New("服务商返回错误：" + ev.Error.Message)
		}
		if len(ev.Choices) > 0 && ev.Choices[0].Delta.Content != "" {
			sb.WriteString(ev.Choices[0].Delta.Content)
			if emit != nil {
				emit(sb.String())
			}
		}
	}
	if err := sc.Err(); err != nil {
		if ctx.Err() != nil {
			return sb.String(), ctx.Err()
		}
		return sb.String(), fmt.Errorf("连接中断：%v", err)
	}
	if emit != nil {
		emit(sb.String())
	}
	return sb.String(), nil
}

func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n]) + "…"
	}
	return s
}

func cloudError(code int, raw []byte) error {
	var d struct {
		Error struct {
			Message string `json:"message"`
			Code    any    `json:"code"`
		} `json:"error"`
		Message string `json:"message"`
	}
	_ = json.Unmarshal(raw, &d)
	detail := d.Error.Message
	if detail == "" {
		detail = d.Message
	}
	if detail == "" {
		detail = truncate(strings.TrimSpace(string(raw)), 200)
	}
	var hint string
	switch {
	case code == 401 || code == 403:
		hint = "API Key 无效或没有权限"
	case code == 404:
		hint = "模型 / 接入点 ID 或接口地址不存在"
	case code == 429:
		hint = "请求太频繁或账户额度不足"
	case code == 400:
		hint = "请求参数有误（请检查模型 / 接入点 ID）"
	case code >= 500:
		hint = "服务商暂时不可用"
	default:
		hint = "请求失败"
	}
	return fmt.Errorf("%s（HTTP %d）：%s", hint, code, detail)
}
