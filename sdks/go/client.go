package sandbox

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type obj = map[string]any
type Label struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}
type OutputSpec struct {
	Path     string `json:"path"`
	Required bool   `json:"required"`
}
type NetworkPolicy struct {
	Mode  string   `json:"mode"`
	Hosts []string `json:"hosts,omitempty"`
}
type WorkspaceSource struct {
	Kind, Directory, Repository, Commit, SourceID string
	IncludeUntracked                              []string
}
type Options struct {
	Initialization                                                                                     *Initialization
	WorkspaceVolume                                                                                    *WorkspaceVolume
	Envs                                                                                               map[string]string
	Name, ManagerID, NodeID, Runtime, Image, TemplateID, Host, CredentialRef, TrustRef, IdempotencyKey string
	CPU, MemoryGiB, DiskGiB                                                                            float64
	TTLMinutes                                                                                         int
	Metadata                                                                                           map[string]string
	WorkspaceSource                                                                                    WorkspaceSource
	UseProjectDefaults                                                                                 bool
	Network                                                                                            NetworkPolicy
}
type SandboxSpec = Options
type RunCommandOpts struct {
	Envs                                          map[string]string
	Background                                    bool
	Timeout, QueueTimeout, ClientWaitTimeout      *time.Duration
	WorkingDirectory, IdempotencyKey, Traceparent string
	Labels                                        []Label
	Outputs                                       []OutputSpec
	RequiredEvidence                              []string
	Network                                       NetworkPolicy
}
type FileWriteOpts = RunCommandOpts
type RunOnceOpts struct {
	Environment SandboxSpec
	Command     RunCommandOpts
}

func Duration(v time.Duration) *time.Duration { return &v }
func String(v string) *string                 { return &v }

type ClientWaitTimeout struct {
	SandboxID, OperationID, ID string
	Snapshot                   any
}

func (e *ClientWaitTimeout) Error() string { return "local observation timed out / 本地观察超时" }

type APIError struct {
	Code, Message string
	Status        int
}

func (e *APIError) Error() string { return e.Code + " " + e.Message }

type Client struct {
	Receipts             ReceiptReader
	Sessions             SessionReader
	base, project, token string
	http                 *http.Client
}
type ClientOption func(*Client)

func WithBaseURL(base string) ClientOption {
	return func(c *Client) { c.base = strings.TrimRight(base, "/") }
}
func New(project, token string, opts ...ClientOption) *Client {
	c := &Client{project: project, token: token, http: &http.Client{Timeout: 60 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	for _, o := range opts {
		o(c)
	}
	c.Receipts = ReceiptReader{c}
	c.Sessions = SessionReader{c}
	return c
}
func key() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b[:])
}
func (c *Client) raw(ctx context.Context, method, path string, b any, k, trace string) ([]byte, http.Header, int, error) {
	u, err := url.Parse(c.base)
	if err != nil || u.Host == "" || u.User != nil || (u.Scheme != "https" && u.Scheme != "http") || u.RawQuery != "" || u.Fragment != "" {
		return nil, nil, 0, errors.New("valid private base URL required")
	}
	var in io.Reader
	if b != nil {
		data, e := json.Marshal(b)
		if e != nil {
			return nil, nil, 0, e
		}
		in = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+"/projects/"+url.PathEscape(c.project)+path, in)
	if err != nil {
		return nil, nil, 0, err
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("X-AgentSandbox-SDK", "Go")
	req.Header.Set("Content-Type", "application/json")
	if k != "" {
		req.Header.Set("Idempotency-Key", k)
	}
	if trace != "" {
		req.Header.Set("traceparent", trace)
	}
	res, err := c.http.Do(req)
	if err != nil {
		return nil, nil, 0, err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	if err != nil {
		return nil, nil, 0, err
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		var p struct {
			Code    string
			Message struct{ En string }
		}
		_ = json.Unmarshal(data, &p)
		return nil, res.Header, res.StatusCode, &APIError{p.Code, p.Message.En, res.StatusCode}
	}
	return data, res.Header, res.StatusCode, nil
}
func (c *Client) call(ctx context.Context, m, path string, b any, k, trace string, out any) (int, error) {
	data, _, status, err := c.raw(ctx, m, path, b, k, trace)
	if err == nil && out != nil {
		err = json.Unmarshal(data, out)
	}
	return status, err
}
func wait(ctx context.Context) error {
	t := time.NewTimer(140 * time.Millisecond)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

type Session struct {
	c      *Client
	id     string
	labels []Label
}
type SessionOption func(*Session)

func WithSessionLabels(l []Label) SessionOption { return func(s *Session) { s.labels = l } }
func (c *Client) Session(id string, opts ...SessionOption) *Session {
	s := &Session{c: c, id: id}
	for _, o := range opts {
		o(s)
	}
	return s
}
func one[T any](x []T) (v T) {
	if len(x) > 0 {
		return x[0]
	}
	return
}
func (s *Session) target(ctx context.Context, o Options) (obj, error) {
	v := obj{}
	if o.Runtime != "" {
		v["mode"] = "create"
		if o.Runtime == "local" || o.Runtime == "ssh" {
			v["mode"] = "attach"
		}
	}
	for k, x := range map[string]string{"manager_id": o.ManagerID, "node_id": o.NodeID, "runtime": o.Runtime, "host": o.Host, "credential_ref": o.CredentialRef, "trust_ref": o.TrustRef} {
		if x != "" {
			v[k] = x
		}
	}
	if o.TemplateID != "" {
		v["artifact"] = obj{"kind": "template", "ref": o.TemplateID}
	} else if o.Image != "" {
		v["artifact"] = obj{"kind": "image", "ref": o.Image}
	}
	size := obj{}
	for k, n := range map[string]float64{"cpu": o.CPU, "memory_gib": o.MemoryGiB, "disk_gib": o.DiskGiB} {
		if n != 0 {
			size[k] = n
		}
	}
	if len(size) > 0 {
		v["resources"] = size
	}

	if o.TTLMinutes != 0 {
		v["ttl_minutes"] = o.TTLMinutes
	}
	if o.Initialization != nil {
		v["initialization"] = o.Initialization
	}
	if o.WorkspaceVolume != nil {
		v["workspace_volume"] = o.WorkspaceVolume
	}
	if o.Envs != nil {
		v["envs"] = o.Envs
	}
	if o.Metadata != nil {
		v["metadata"] = o.Metadata
	}
	if o.Network.Mode != "" {
		v["network"] = o.Network
	}
	if o.WorkspaceSource.Kind != "" {
		src, e := s.source(ctx, o.WorkspaceSource)
		if e != nil {
			return nil, e
		}
		v["workspace_source"] = src
	}
	return v, nil
}
func (s *Session) open(ctx context.Context, o Options) (*Box, error) {
	v, err := s.target(ctx, o)
	if err != nil {
		return nil, err
	}
	if o.Name == "" {
		o.Name = s.id
	}
	if o.IdempotencyKey == "" {
		o.IdempotencyKey = key()
	}
	var r struct {
		ID    string `json:"sandbox_id"`
		State string
	}
	_, err = s.c.call(ctx, "POST", "/environments", obj{"name": o.Name, "environment": v, "session_id": s.id, "session_labels": s.labels}, o.IdempotencyKey, "", &r)
	if err != nil {
		return nil, err
	}
	c, cancel := context.WithTimeout(ctx, 120*time.Second)
	defer cancel()
	for r.State == "provisioning" {
		if err = wait(c); err != nil {
			return nil, &ClientWaitTimeout{SandboxID: r.ID}
		}
		_, err = s.c.call(c, "GET", "/environments/"+url.PathEscape(r.ID), nil, "", "", &r)
		if err != nil {
			return nil, err
		}
	}
	if r.State != "running" {
		return nil, fmt.Errorf("environment %s", r.State)
	}
	return box(s, r.ID), nil
}
func (s *Session) CreateContainer(ctx context.Context, o ...Options) (*Box, error) {
	return s.open(ctx, one(o))
}
func (s *Session) CreateFromTemplate(ctx context.Context, o Options) (*Box, error) {
	return s.open(ctx, o)
}
func (s *Session) CreateVM(ctx context.Context, opts ...Options) (*Box, error) {
	o := one(opts)
	if o.Runtime == "" {
		o.Runtime = "firecracker"
	}
	return s.open(ctx, o)
}
func (s *Session) AttachLocal(ctx context.Context, opts ...Options) (*Box, error) {
	o := one(opts)
	o.Runtime = "local"
	return s.open(ctx, o)
}
func (s *Session) AttachSSH(ctx context.Context, o Options) (*Box, error) {
	o.Runtime = "ssh"
	return s.open(ctx, o)
}
func (s *Session) Connect(ctx context.Context, id string) (*Box, error) {
	var r struct{ State string }
	_, err := s.c.call(ctx, "GET", "/environments/"+url.PathEscape(id), nil, "", "", &r)
	if err != nil {
		return nil, err
	}
	if r.State != "running" && r.State != "paused" {
		return nil, errors.New("workspace unavailable")
	}
	return box(s, id), nil
}
func (s *Session) RunOnce(ctx context.Context, argv []string, opts ...RunOnceOpts) (*Execution, error) {
	o := one(opts)
	v, e := s.target(ctx, o.Environment)
	if e != nil {
		return nil, e
	}
	return s.run(ctx, v, obj{"type": "exec", "argv": argv}, o.Command)
}

type Pending struct {
	ID        string `json:"operation_id"`
	SandboxID string `json:"sandbox_id"`
	c         *Client
}

func (s *Session) submit(ctx context.Context, env, call obj, o RunCommandOpts) (*Pending, error) {
	b := obj{"environment": env, "session_id": s.id, "call": call}
	if s.labels != nil {
		b["session_labels"] = s.labels
	}
	if o.Background {
		call["background"] = true
	}
	if o.WorkingDirectory != "" {
		call["cwd"] = o.WorkingDirectory
	}
	if o.Envs != nil {
		call["envs"] = o.Envs
	}
	if o.Labels != nil {
		call["labels"] = o.Labels
	}
	if o.Timeout != nil {
		b["run_timeout_ms"] = o.Timeout.Milliseconds()
	}
	if o.QueueTimeout != nil {
		b["wait_timeout_ms"] = o.QueueTimeout.Milliseconds()
	}
	if o.Outputs != nil {
		b["outputs"] = o.Outputs
	}
	if o.RequiredEvidence != nil {
		b["required_evidence"] = o.RequiredEvidence
	}
	if o.Network.Mode != "" {
		b["network"] = o.Network
	}
	if o.IdempotencyKey == "" {
		o.IdempotencyKey = key()
	}
	r := &Pending{c: s.c}
	_, err := s.c.call(ctx, "POST", "/operations", b, o.IdempotencyKey, o.Traceparent, r)
	return r, err
}

type CommandError struct {
	Code, Message, Source string
	RemoteExitConfirmed   bool `json:"remote_exit_confirmed"`
	RemoteExitCode        *int `json:"remote_exit_code"`
}
type LogMessage struct{ Text string }
type Execution struct {
	ID          string
	OperationID string `json:"operation_id"`
	SandboxID   string `json:"sandbox_id"`
	Background  bool
	ExitCode    *int    `json:"exit_code"`
	StartedAt   *string `json:"started_at"`
	FinishedAt  *string `json:"finished_at"`
	Logs        struct{ Stdout, Stderr []LogMessage }
	Error       *CommandError
	Outputs     Outputs `json:"-"`
	File        FileResult
	HTTP        *ServiceResponse `json:"http"`
}

func (h *Pending) Wait(ctx context.Context) (*Execution, error) {
	for {
		var r Execution
		status, err := h.c.call(ctx, "GET", "/operations/"+url.PathEscape(h.ID)+"/result", nil, "", "", &r)
		if err != nil {
			return nil, err
		}
		if status != 202 {
			r.Outputs = Outputs{h.c, "/operations/" + h.ID + "/outputs"}
			return &r, nil
		}
		if err = wait(ctx); err != nil {
			return nil, err
		}
	}
}
func (s *Session) run(ctx context.Context, env, call obj, o RunCommandOpts) (*Execution, error) {
	var cancel context.CancelFunc
	if o.ClientWaitTimeout != nil {
		ctx, cancel = context.WithTimeout(ctx, *o.ClientWaitTimeout)
		defer cancel()
	}
	h, err := s.submit(ctx, env, call, o)
	var result *Execution
	if err == nil {
		result, err = h.Wait(ctx)
	}
	if o.ClientWaitTimeout != nil && errors.Is(ctx.Err(), context.DeadlineExceeded) {
		e := &ClientWaitTimeout{}
		if h != nil {
			e.SandboxID = h.SandboxID
			e.OperationID = h.ID
		}
		return nil, e
	}
	return result, err
}

func (c *Client) ByKey(ctx context.Context, step string) (map[string]any, error) {
	var v map[string]any
	_, e := c.call(ctx, "GET", "/operation-receipts/by-key?key="+url.QueryEscape(step), nil, "", "", &v)
	return v, e
}

type ReceiptReader struct{ c *Client }

func (r ReceiptReader) ByKey(ctx context.Context, k string) (map[string]any, error) {
	return r.c.ByKey(ctx, k)
}

type SessionReader struct{ c *Client }

func (r SessionReader) Timeline(ctx context.Context, id string) (map[string]any, error) {
	var v map[string]any
	_, e := r.c.call(ctx, "GET", "/sessions/"+url.PathEscape(id)+"/timeline", nil, "", "", &v)
	return v, e
}

func (r SessionReader) TimelinePage(ctx context.Context, id string, filters url.Values) (map[string]any, error) {
	var v map[string]any
	_, e := r.c.call(ctx, "GET", "/sessions/"+url.PathEscape(id)+"/timeline?"+filters.Encode(), nil, "", "", &v)
	return v, e
}
