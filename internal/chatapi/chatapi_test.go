package chatapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestStreamSSE(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v3/chat/completions" || r.Header.Get("Authorization") != "Bearer k-123" {
			w.WriteHeader(401)
			fmt.Fprint(w, `{"error":{"message":"bad key"}}`)
			return
		}
		var body struct {
			Model    string `json:"model"`
			Stream   bool   `json:"stream"`
			Messages []struct{ Role, Content string }
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body.Model != "ep-1" || !body.Stream || len(body.Messages) != 2 || body.Messages[0].Role != "system" {
			w.WriteHeader(400)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		for _, p := range []string{"你好", "，我是", "测试助手。"} {
			b, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]string{"content": p}}}})
			fmt.Fprintf(w, "data: %s\n\n", b)
			w.(http.Flusher).Flush()
		}
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer srv.Close()
	var got []string
	out, err := Stream(context.Background(), srv.URL+"/api/v3/", "k-123", "ep-1",
		[]Message{{"system", "sys"}, {"user", "hi"}}, func(s string) { got = append(got, s) })
	if err != nil || out != "你好，我是测试助手。" {
		t.Fatalf("out=%q err=%v", out, err)
	}
	if len(got) < 3 || got[0] != "你好" {
		t.Fatalf("增量：%v", got)
	}
	_, err = Stream(context.Background(), srv.URL+"/api/v3", "wrong", "ep-1", []Message{{"user", "hi"}}, nil)
	if err == nil || !strings.Contains(err.Error(), "API Key 无效") || !strings.Contains(err.Error(), "bad key") {
		t.Fatalf("401 错误信息：%v", err)
	}
}

func TestNormalizeBaseURL(t *testing.T) {
	for in, want := range map[string]string{
		"https://api.deepseek.com/v1/":             "https://api.deepseek.com/v1",
		" https://x/v1/chat/completions ":          "https://x/v1",
		"https://ark.cn-beijing.volces.com/api/v3": "https://ark.cn-beijing.volces.com/api/v3",
	} {
		if got := NormalizeBaseURL(in); got != want {
			t.Errorf("%q → %q，期望 %q", in, got, want)
		}
	}
}
