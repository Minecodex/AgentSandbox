package sandbox

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"strconv"
	"strings"
)

type FilesystemOpts struct {
	ExpectedVersion string         `json:"-"`
	Parents         bool           `json:"parents,omitempty"`
	Recursive       bool           `json:"recursive,omitempty"`
	Mode            *uint32        `json:"mode,omitempty"`
	Depth           *uint32        `json:"depth,omitempty"`
	Offset          uint64         `json:"offset,omitempty"`
	Limit           *uint64        `json:"limit,omitempty"`
	Pattern         string         `json:"pattern,omitempty"`
	Destination     string         `json:"destination,omitempty"`
	Command         RunCommandOpts `json:"-"`
}
type FileEntry struct {
	Path, Name, Type, Version string
	SizeBytes                 uint64 `json:"size_bytes"`
	Mode                      *uint32
	ModifiedAt                *string `json:"modified_at"`
}
type FileResult struct {
	Path, Name, Type, SHA256, Base64, Version string
	ChunkSHA256                               string `json:"chunk_sha256"`
	SizeBytes                                 uint64 `json:"size_bytes"`
	NextOffset                                uint64 `json:"next_offset"`
	HasMore                                   bool   `json:"has_more"`
	Mode                                      *uint32
	Entries                                   []FileEntry
	Truncated                                 bool
	Scanned                                   uint64
}
type WriteEntry struct {
	Path    string
	Data    []byte
	Mode    *uint32
	Parents bool
}

func filePath(path string, root bool) (string, error) {
	value := strings.ReplaceAll(path, "\\", "/")
	for _, prefix := range []string{"/workspace", "C:/workspace"} {
		if strings.EqualFold(value, prefix) {
			value = "."
		} else if strings.HasPrefix(strings.ToLower(value), strings.ToLower(prefix)+"/") {
			value = value[len(prefix)+1:]
		}
	}
	if root && (value == "" || value == ".") {
		return ".", nil
	}
	if value == "" || strings.ContainsAny(value, ":\x00") {
		return "", errors.New("invalid workspace path / 工作区路径无效")
	}
	for _, p := range strings.Split(value, "/") {
		if p == "" || p == "." || p == ".." {
			return "", errors.New("path must stay in workspace / 路径必须位于工作区")
		}
	}
	return value, nil
}
func (f Files) operation(ctx context.Context, action, path string, o FilesystemOpts, extra obj) (*Execution, error) {
	path, e := filePath(path, action == "list" || action == "search" || action == "stat")
	if e != nil {
		return nil, e
	}
	env, e := f.b.env()
	if e != nil {
		return nil, e
	}
	call := obj{"type": "files." + action, "path": path, "file_options": o}
	for k, v := range extra {
		call[k] = v
	}
	return f.b.s.run(ctx, env, call, o.Command)
}
func (f Files) WriteBytes(ctx context.Context, path string, data []byte, options ...FilesystemOpts) (*Execution, error) {
	o := one(options)
	env, e := f.b.env()
	if e != nil {
		return nil, e
	}
	path, e = filePath(path, false)
	if e != nil {
		return nil, e
	}
	opts := obj{"data_base64": base64.StdEncoding.EncodeToString(data), "parents": o.Parents}
	if o.Mode != nil {
		opts["mode"] = *o.Mode
	}
	call := obj{"type": "files.write", "path": path, "file_options": opts}
	if o.ExpectedVersion != "" {
		call["expected_version"] = o.ExpectedVersion
	}
	return f.b.s.run(ctx, env, call, o.Command)
}
func (f Files) ReadChunks(ctx context.Context, path string, o FilesystemOpts, accept func([]byte) error) error {
	remaining := o.Limit
	offset := o.Offset
	version := ""
	for remaining == nil || *remaining > 0 {
		size := uint64(1024 * 1024)
		if remaining != nil && *remaining < size {
			size = *remaining
		}
		part := o
		part.Offset = offset
		part.Limit = &size
		r, e := f.operation(ctx, "read", path, part, nil)
		if e != nil {
			return e
		}
		if version != "" && version != r.File.Version {
			return &APIError{Code: "FileChanged", Message: "file changed during read / 读取期间文件已变化"}
		}
		version = r.File.Version
		data, e := base64.StdEncoding.DecodeString(r.File.Base64)
		if e != nil {
			return e
		}
		sum := sha256.Sum256(data)
		if hex.EncodeToString(sum[:]) != r.File.ChunkSHA256 {
			return &APIError{Code: "IntegrityError", Message: "file chunk checksum mismatch / 文件分块校验失败"}
		}
		if len(data) > 0 {
			if e = accept(data); e != nil {
				return e
			}
		}
		if !r.File.HasMore || len(data) == 0 {
			return nil
		}
		offset = r.File.NextOffset
		if remaining != nil {
			next := *remaining - uint64(len(data))
			remaining = &next
		}
	}
	return nil
}
func (f Files) ReadText(ctx context.Context, path string) (string, error) {
	b, e := f.ReadBytes(ctx, path)
	return string(b), e
}
func (f Files) ListDirectory(ctx context.Context, path string, options ...FilesystemOpts) (FileResult, error) {
	r, e := f.operation(ctx, "list", path, one(options), nil)
	if e != nil {
		return FileResult{}, e
	}
	return r.File, nil
}
func (f Files) Search(ctx context.Context, path, pattern string, options ...FilesystemOpts) (FileResult, error) {
	o := one(options)
	o.Pattern = pattern
	r, e := f.operation(ctx, "search", path, o, nil)
	if e != nil {
		return FileResult{}, e
	}
	return r.File, nil
}
func (f Files) Stat(ctx context.Context, path string) (FileResult, error) {
	r, e := f.operation(ctx, "stat", path, FilesystemOpts{}, nil)
	if e != nil {
		return FileResult{}, e
	}
	return r.File, nil
}
func (f Files) Mkdir(ctx context.Context, path string, options ...FilesystemOpts) (*Execution, error) {
	return f.operation(ctx, "mkdir", path, one(options), nil)
}
func (f Files) Remove(ctx context.Context, path string, options ...FilesystemOpts) (*Execution, error) {
	return f.operation(ctx, "remove", path, one(options), nil)
}
func (f Files) Rename(ctx context.Context, path, destination string, options ...FilesystemOpts) (*Execution, error) {
	o := one(options)
	var e error
	o.Destination, e = filePath(destination, false)
	if e != nil {
		return nil, e
	}
	return f.operation(ctx, "rename", path, o, nil)
}
func (f Files) Chmod(ctx context.Context, path string, mode uint32) (*Execution, error) {
	return f.operation(ctx, "chmod", path, FilesystemOpts{Mode: &mode}, nil)
}
func (f Files) WriteFiles(ctx context.Context, entries []WriteEntry, opts ...RunCommandOpts) ([]*Execution, error) {
	var out []*Execution
	for index, v := range entries {
		command := one(opts)
		if command.IdempotencyKey != "" {
			sum := sha256.Sum256([]byte(command.IdempotencyKey + ":files:" + strconv.Itoa(index)))
			command.IdempotencyKey = hex.EncodeToString(sum[:])
		}
		r, e := f.WriteBytes(ctx, v.Path, v.Data, FilesystemOpts{Mode: v.Mode, Parents: v.Parents, Command: command})
		if e != nil {
			return out, e
		}
		out = append(out, r)
	}
	return out, nil
}
