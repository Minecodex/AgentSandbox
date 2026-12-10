package sandbox

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/url"
	"strconv"
	"sync/atomic"
	"time"
)

type Box struct {
	ID       string
	s        *Session
	path     string
	closed   atomic.Bool
	Commands Commands
	Files    Files
}

func box(s *Session, id string) *Box {
	b := &Box{ID: id, s: s, path: "/environments/" + url.PathEscape(id)}
	b.Commands = Commands{b}
	b.Files = Files{b}
	return b
}
func (b *Box) env() (obj, error) {
	if b.closed.Load() {
		return nil, errors.New("workspace client closed")
	}
	return obj{"mode": "connect", "sandbox_id": b.ID}, nil
}
func (b *Box) Close() error { b.closed.Store(true); return nil }

type Release struct {
	State, Action        string
	RequestedAt          string  `json:"requested_at"`
	ConfirmedAt          *string `json:"confirmed_at"`
	CommandStopConfirmed bool    `json:"command_stop_confirmed"`
	b                    *Box
}

func (b *Box) Kill(ctx context.Context) (*Release, error) {
	r := &Release{b: b}
	_, e := b.s.c.call(ctx, "DELETE", b.path, nil, "", "", r)
	return r, e
}
func (b *Box) Destroy(ctx context.Context) (*Release, error) { defer b.Close(); return b.Kill(ctx) }
func (b *Box) GetRelease(ctx context.Context) (*Release, error) {
	var r struct{ Release *Release }
	_, e := b.s.c.call(ctx, "GET", b.path, nil, "", "", &r)
	if r.Release != nil {
		r.Release.b = b
	}
	return r.Release, e
}
func (r *Release) Wait(ctx context.Context) (*Release, error) {
	if _, ok := ctx.Deadline(); !ok {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
	}
	current := r
	for current.State != "confirmed" {
		if e := wait(ctx); e != nil {
			return nil, observationError(ctx, e, r.b.ID, current)
		}
		v, e := r.b.GetRelease(ctx)
		if e != nil {
			return nil, observationError(ctx, e, r.b.ID, current)
		}
		if v == nil {
			return nil, errors.New("release receipt unavailable")
		}
		current = v
	}
	return current, nil
}

func observationError(ctx context.Context, err error, sandboxID string, snapshot any) error {
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return &ClientWaitTimeout{SandboxID: sandboxID, Snapshot: snapshot}
	}
	return err
}
func (b *Box) PatchMetadata(ctx context.Context, patch map[string]*string) (map[string]string, error) {
	if _, e := b.env(); e != nil {
		return nil, e
	}
	var v struct{ Metadata map[string]string }
	_, e := b.s.c.call(ctx, "PATCH", b.path+"/metadata", patch, "", "", &v)
	return v.Metadata, e
}

type Commands struct{ b *Box }

func (c Commands) Run(ctx context.Context, argv []string, opts ...RunCommandOpts) (*Execution, error) {
	env, e := c.b.env()
	if e != nil {
		return nil, e
	}
	return c.b.s.run(ctx, env, obj{"type": "exec", "argv": argv}, one(opts))
}
func (c Commands) Submit(ctx context.Context, argv []string, opts ...RunCommandOpts) (*Pending, error) {
	env, e := c.b.env()
	if e != nil {
		return nil, e
	}
	return c.b.s.submit(ctx, env, obj{"type": "exec", "argv": argv}, one(opts))
}
func (c Commands) RunInSession(ctx context.Context, id, cmd string, opts ...RunCommandOpts) (*Execution, error) {
	env, e := c.b.env()
	if e != nil {
		return nil, e
	}
	return c.b.s.run(ctx, env, obj{"type": "shell.run", "shell_session_id": id, "command": cmd}, one(opts))
}
func (c Commands) CreateSession(ctx context.Context, cwd string) (string, error) {
	var r struct {
		ID    string `json:"session_id"`
		State string
	}
	p := c.b.path + "/shell-sessions"
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	_, e := c.b.s.c.call(ctx, "POST", p, obj{"cwd": cwd}, "", "", &r)
	for e == nil && r.State == "opening" {
		if e = wait(ctx); e == nil {
			_, e = c.b.s.c.call(ctx, "GET", p+"/"+url.PathEscape(r.ID), nil, "", "", &r)
		}
	}
	if e == nil && r.State != "open" {
		e = errors.New("shell unavailable")
	}
	return r.ID, e
}
func (c Commands) DeleteSession(ctx context.Context, id string) error {
	_, e := c.b.s.c.call(ctx, "DELETE", c.b.path+"/shell-sessions/"+url.PathEscape(id), nil, "", "", nil)
	return e
}

type CommandStatus struct {
	ID, Content string
	Running     bool
	ExitCode    *int `json:"exit_code"`
}

func (c Commands) GetCommandStatus(ctx context.Context, id string) (CommandStatus, error) {
	var r CommandStatus
	_, e := c.b.s.c.call(ctx, "GET", c.b.path+"/commands/"+url.PathEscape(id)+"/status", nil, "", "", &r)
	return r, e
}

type LogChunk struct {
	Content string
	Cursor  int
	HasMore bool
}

func (c Commands) GetBackgroundCommandLogs(ctx context.Context, id string, cursor int) (LogChunk, error) {
	b, h, _, e := c.b.s.c.raw(ctx, "GET", c.b.path+"/commands/"+url.PathEscape(id)+"/logs?cursor="+strconv.Itoa(cursor), nil, "", "")
	n, _ := strconv.Atoi(h.Get("EXECD-COMMANDS-TAIL-CURSOR"))
	return LogChunk{string(b), n, h.Get("X-Command-Has-More") == "true"}, e
}
func (c Commands) Interrupt(ctx context.Context, id string) error {
	_, e := c.b.s.c.call(ctx, "POST", c.b.path+"/commands/"+url.PathEscape(id)+"/interrupt", obj{}, "", "", nil)
	return e
}

type Files struct{ b *Box }

func (f Files) WriteText(ctx context.Context, path, text string, opts ...FileWriteOpts) (*Execution, error) {
	var pathErr error
	path, pathErr = filePath(path, false)
	if pathErr != nil {
		return nil, pathErr
	}
	env, e := f.b.env()
	if e != nil {
		return nil, e
	}
	return f.b.s.run(ctx, env, obj{"type": "files.write", "path": path, "text": text}, one(opts))
}
func (f Files) ReadBytes(ctx context.Context, path string, opts ...FilesystemOpts) ([]byte, error) {
	var out []byte
	err := f.ReadChunks(ctx, path, one(opts), func(b []byte) error { out = append(out, b...); return nil })
	return out, err
}

type Outputs struct {
	c    *Client
	path string
}
type OutputFile struct {
	ID                   string `json:"output_id"`
	Path, Status, SHA256 string
	Required             bool
	Size                 int64  `json:"size_bytes"`
	Reason               string `json:"reason_code"`
}
type OutputReport struct {
	State   string
	Settled bool
	Files   []OutputFile
}

func (o Outputs) List(ctx context.Context) (OutputReport, error) {
	var r struct {
		Status string
		Items  []OutputFile
	}
	_, e := o.c.call(ctx, "GET", o.path, nil, "", "", &r)
	settled := e == nil
	for _, f := range r.Items {
		if f.Status == "staged" || f.Status == "pending" {
			settled = false
		}
	}
	return OutputReport{r.Status, settled, r.Items}, e
}
func (o Outputs) Wait(ctx context.Context) (OutputReport, error) {
	if _, ok := ctx.Deadline(); !ok {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
	}
	latest := OutputReport{State: "pending"}
	for {
		r, e := o.List(ctx)
		if e != nil {
			return latest, observationError(ctx, e, "", latest)
		}
		latest = r
		if r.Settled {
			return r, nil
		}
		if e = wait(ctx); e != nil {
			return latest, observationError(ctx, e, "", latest)
		}
	}
}

type Download struct {
	OutputFile
	DownloadStatus string
	Bytes          []byte
}

func (o Outputs) Download(ctx context.Context, path string) (Download, error) {
	r, e := o.List(ctx)
	if e != nil {
		return Download{}, e
	}
	for _, f := range r.Files {
		if f.Path != path {
			continue
		}
		v := Download{OutputFile: f, DownloadStatus: "unavailable"}
		if f.Status != "ready" {
			return v, nil
		}
		b, _, status, e := o.c.raw(ctx, "GET", o.path+"/"+url.PathEscape(f.ID)+"/content", nil, "", "")
		if status == 401 || status == 403 {
			return v, e
		}
		h := sha256.Sum256(b)
		if e != nil || hex.EncodeToString(h[:]) != f.SHA256 || int64(len(b)) != f.Size {
			v.DownloadStatus = "failed"
			v.Reason = "integrity"
			return v, nil
		}
		v.DownloadStatus = "downloaded"
		v.Bytes = b
		return v, nil
	}
	return Download{}, errors.New("undeclared file")
}
