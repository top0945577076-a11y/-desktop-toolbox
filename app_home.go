//go:build windows || darwin

package main

import (
	"sync"
	"time"
)

var idxCache struct {
	sync.Mutex
	n  int64
	at time.Time
}

// GetIndexedCount 超级搜索卡片显示的已索引文件数（macOS：Spotlight；Windows：-1 = 实时搜索，无索引）。结果缓存 10 分钟。
func (a *App) GetIndexedCount() int64 {
	idxCache.Lock()
	if !idxCache.at.IsZero() && time.Since(idxCache.at) < 10*time.Minute {
		n := idxCache.n
		idxCache.Unlock()
		return n
	}
	idxCache.Unlock()
	n := indexedFileCount()
	idxCache.Lock()
	idxCache.n, idxCache.at = n, time.Now()
	idxCache.Unlock()
	return n
}
