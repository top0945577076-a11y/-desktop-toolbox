//go:build windows

package main

// indexedFileCount Windows 版的文件搜索是实时遍历（不建索引），返回 -1。
func indexedFileCount() int64 { return -1 }
