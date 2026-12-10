package sandbox

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"github.com/coder/websocket"
	"net/url"
	"strings"
)

type ChannelOpts struct {
	Labels      []Label
	Traceparent string
}

type Initialization struct {
	Commands  []InitializationCommand `json:"commands"`
	TimeoutMS int64                   `json:"timeout_ms,omitempty"`
}
type InitializationCommand struct {
	Type    string            `json:"type"`
	Argv    []string          `json:"argv,omitempty"`
	Command string            `json:"command,omitempty"`
	Envs    map[string]string `json:"envs,omitempty"`
}
type WorkspaceVolume struct {
	ID       string `json:"id"`
	ReadOnly bool   `json:"read_only"`
}
type PrewarmConfig struct {
	ID         string `json:"id,omitempty"`
	Name       string `json:"name"`
	TemplateID string `json:"template_id"`
	ManagerID  string `json:"manager_id"`
	Desired    int    `json:"desired"`
	TTLMinutes int    `json:"ttl_minutes,omitempty"`
}

func (c *Client) CreateVolume(ctx context.Context, name, manager string, size float64, idempotencyKey string) (obj, error) {
	if idempotencyKey == "" {
		idempotencyKey = key()
	}
	var v obj
	_, e := c.call(ctx, "POST", "/volumes", obj{"name": name, "manager_id": manager, "capacity_gib": size}, idempotencyKey, "", &v)
	return v, e
}
func (c *Client) ListVolumes(ctx context.Context) (obj, error) {
	var v obj
	_, e := c.call(ctx, "GET", "/volumes", nil, "", "", &v)
	return v, e
}
func (c *Client) GetVolume(ctx context.Context, id string) (obj, error) {
	var v obj
	_, e := c.call(ctx, "GET", "/volumes/"+url.PathEscape(id), nil, "", "", &v)
	return v, e
}
func (c *Client) DeleteVolume(ctx context.Context, id string) (obj, error) {
	var v obj
	_, e := c.call(ctx, "DELETE", "/volumes/"+url.PathEscape(id), nil, "", "", &v)
	return v, e
}
func (c *Client) ConfigurePrewarm(ctx context.Context, v PrewarmConfig) (obj, error) {
	var r obj
	_, e := c.call(ctx, "POST", "/prewarm", v, "", "", &r)
	return r, e
}
func (c *Client) ListPrewarm(ctx context.Context) (obj, error) {
	var v obj
	_, e := c.call(ctx, "GET", "/prewarm", nil, "", "", &v)
	return v, e
}
func (s *Session) AcquireWarm(ctx context.Context, config, name string, metadata map[string]string, idempotencyKey string) (*Box, error) {
	if idempotencyKey == "" {
		idempotencyKey = key()
	}
	if metadata == nil {
		metadata = map[string]string{}
	}
	var v struct {
		ID string `json:"sandbox_id"`
	}
	_, e := s.c.call(ctx, "POST", "/prewarm/"+url.PathEscape(config)+"/acquire", obj{"name": name, "metadata": metadata, "session_id": s.id, "session_labels": s.labels}, idempotencyKey, "", &v)
	if e != nil {
		return nil, e
	}
	return box(s, v.ID), nil
}
func (b *Box) OpenChannel(ctx context.Context, port uint16, options ...ChannelOpts) (obj, error) {
	if _, e := b.env(); e != nil {
		return nil, e
	}
	var v obj
	_, e := b.s.c.call(ctx, "POST", b.path+"/channels", obj{"port": port, "session_id": b.s.id, "session_labels": b.s.labels, "labels": channelLabels(one(options))}, "", one(options).Traceparent, &v)
	return v, e
}
func (b *Box) ConnectService(ctx context.Context, port uint16, path string, options ...ChannelOpts) (*websocket.Conn, error) {
	if !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") {
		return nil, errors.New("invalid service path")
	}
	v, e := b.OpenChannel(ctx, port, options...)
	if e != nil {
		return nil, e
	}
	address := strings.Replace(strings.TrimRight(v["url"].(string), "/"), "http", "ws", 1) + path
	conn, _, e := websocket.Dial(ctx, address, nil)
	if e == nil {
		conn.SetReadLimit(16 * 1024 * 1024)
	}
	return conn, e
}

type Terminal struct {
	ID, OperationID string
	b               *Box
}
type TerminalChannel struct {
	Cursor  uint64
	conn    *websocket.Conn
	pending []byte
}

func (b *Box) OpenTerminal(ctx context.Context, argv []string, opts ...RunCommandOpts) (*Terminal, error) {
	env, e := b.env()
	if e != nil {
		return nil, e
	}
	o := one(opts)
	o.Background = true
	call := obj{"type": "terminal.open"}
	if len(argv) > 0 {
		call["argv"] = argv
	}
	r, e := b.s.run(ctx, env, call, o)
	if e != nil {
		return nil, e
	}
	if r.ID == "" {
		return nil, errors.New("missing terminal ID")
	}
	return b.Terminal(r.ID, r.OperationID), nil
}
func (b *Box) Terminal(id, op string) *Terminal { return &Terminal{ID: id, OperationID: op, b: b} }
func (t *Terminal) Connect(ctx context.Context, cursor uint64, readOnly bool, options ...ChannelOpts) (*TerminalChannel, error) {
	var v struct {
		URL string `json:"url"`
	}
	_, e := t.b.s.c.call(ctx, "POST", t.b.path+"/channels", obj{"kind": "terminal", "terminal_id": t.ID, "cursor": cursor, "read_only": readOnly, "session_id": t.b.s.id, "session_labels": t.b.s.labels, "labels": channelLabels(one(options))}, "", one(options).Traceparent, &v)
	if e != nil {
		return nil, e
	}
	conn, _, e := websocket.Dial(ctx, v.URL, nil)
	if e != nil {
		return nil, e
	}
	conn.SetReadLimit(262144)
	return &TerminalChannel{Cursor: cursor, conn: conn}, nil
}
func (t *Terminal) Close(ctx context.Context) error { return t.b.Commands.Interrupt(ctx, t.ID) }
func (t *TerminalChannel) send(ctx context.Context, v obj) error {
	b, e := json.Marshal(v)
	if e != nil {
		return e
	}
	return t.conn.Write(ctx, websocket.MessageBinary, append(b, '\n'))
}
func (t *TerminalChannel) Write(ctx context.Context, b []byte) error {
	if len(b) > 32768 {
		return errors.New("terminal input limit")
	}
	return t.send(ctx, obj{"type": "input", "data_base64": base64.StdEncoding.EncodeToString(b)})
}
func (t *TerminalChannel) Resize(ctx context.Context, cols, rows int) error {
	return t.send(ctx, obj{"type": "resize", "cols": cols, "rows": rows})
}
func (t *TerminalChannel) Interrupt(ctx context.Context) error {
	return t.send(ctx, obj{"type": "interrupt"})
}
func (t *TerminalChannel) Next(ctx context.Context) (obj, error) {
	for {
		if i := bytes.IndexByte(t.pending, '\n'); i >= 0 {
			var v obj
			e := json.Unmarshal(t.pending[:i], &v)
			t.pending = t.pending[i+1:]
			if e != nil {
				return nil, e
			}
			switch v["type"] {
			case "heartbeat":
				continue
			case "output":
				t.Cursor = uint64(v["next_cursor"].(float64))
			case "gap":
				t.Cursor = uint64(v["cursor"].(float64))
			}
			return v, nil
		}
		kind, b, e := t.conn.Read(ctx)
		if e != nil {
			return nil, e
		}
		if kind != websocket.MessageBinary {
			return nil, errors.New("binary terminal frames required")
		}
		t.pending = append(t.pending, b...)
		if len(t.pending) > 262144 {
			return nil, errors.New("terminal frame limit")
		}
	}
}
func (t *TerminalChannel) Disconnect() error {
	return t.conn.Close(websocket.StatusNormalClosure, "observer disconnected")
}

func (c *Client) DeletePrewarm(ctx context.Context, id string) error {
	_, e := c.call(ctx, "DELETE", "/prewarm/"+url.PathEscape(id), nil, "", "", nil)
	return e
}

func channelLabels(o ChannelOpts) []Label {
	if o.Labels == nil {
		return []Label{}
	}
	return o.Labels
}
