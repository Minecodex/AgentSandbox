package sandbox

import (
	"context"
	"errors"
	"net/url"
	"time"
)

type LifecycleTask struct {
	TaskID           string `json:"task_id"`
	SandboxID        string `json:"sandbox_id"`
	Action, State    string
	EnvironmentState string `json:"environment_state"`
	Result           map[string]any
	CompletedAt      *string `json:"completed_at"`
	b                *Box
}

func (b *Box) GetInfo(ctx context.Context) (map[string]any, error) {
	if _, e := b.env(); e != nil {
		return nil, e
	}
	var v map[string]any
	_, e := b.s.c.call(ctx, "GET", b.path, nil, "", "", &v)
	return v, e
}
func (b *Box) GetCapabilities(ctx context.Context) (map[string]any, error) {
	v, e := b.GetInfo(ctx)
	if e != nil {
		return nil, e
	}
	m, _ := v["manager_id"].(string)
	var out map[string]any
	_, e = b.s.c.call(ctx, "GET", "/managers/"+url.PathEscape(m)+"/capabilities", nil, "", "", &out)
	return out, e
}
func (b *Box) GetMetrics(ctx context.Context) (map[string]any, error) {
	if _, e := b.env(); e != nil {
		return nil, e
	}
	var out map[string]any
	_, e := b.s.c.call(ctx, "GET", b.path+"/metrics", nil, "", "", &out)
	return out, e
}
func (b *Box) Renew(ctx context.Context, d time.Duration) (map[string]any, error) {
	if _, e := b.env(); e != nil {
		return nil, e
	}
	if d <= 0 || d%time.Minute != 0 {
		return nil, errors.New("renewal must use whole minutes / 续租应使用整分钟")
	}
	var out map[string]any
	_, e := b.s.c.call(ctx, "POST", b.path+"/renew", obj{"minutes": int64(d / time.Minute)}, "", "", &out)
	return out, e
}
func (b *Box) lifecycle(ctx context.Context, action string, body obj) (*LifecycleTask, error) {
	if _, e := b.env(); e != nil {
		return nil, e
	}
	body["session_id"] = b.s.id
	body["session_labels"] = b.s.labels
	r := &LifecycleTask{b: b}
	_, e := b.s.c.call(ctx, "POST", b.path+"/lifecycle/"+action, body, "", "", r)
	return r, e
}
func (b *Box) Pause(ctx context.Context) (*LifecycleTask, error) {
	return b.lifecycle(ctx, "pause", obj{})
}
func (b *Box) Resume(ctx context.Context) (*LifecycleTask, error) {
	return b.lifecycle(ctx, "resume", obj{})
}

type SnapshotOpts struct{ Exclude []string }

func (b *Box) CreateSnapshot(ctx context.Context, name string, options ...SnapshotOpts) (*LifecycleTask, error) {
	body := obj{"session_id": b.s.id, "session_labels": b.s.labels}
	if len(options) > 0 && options[0].Exclude != nil {
		body["exclude"] = options[0].Exclude
	}
	if name != "" {
		body["name"] = name
	}
	return b.lifecycle(ctx, "snapshot", body)
}
func (t *LifecycleTask) Get(ctx context.Context) (*LifecycleTask, error) {
	r := &LifecycleTask{b: t.b}
	_, e := t.b.s.c.call(ctx, "GET", "/lifecycle-tasks/"+url.PathEscape(t.TaskID), nil, "", "", r)
	return r, e
}
func (t *LifecycleTask) Wait(ctx context.Context) (*LifecycleTask, error) {
	if _, ok := ctx.Deadline(); !ok {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
	}
	current := t
	for current.State != "succeeded" && current.State != "failed" && current.State != "cancelled" {
		v, e := current.Get(ctx)
		if e != nil {
			return nil, observationError(ctx, e, t.b.ID, current)
		}
		current = v
		if current.State == "pending" || current.State == "requested" {
			if e = wait(ctx); e != nil {
				return nil, observationError(ctx, e, t.b.ID, current)
			}
		}
	}
	if current.State != "succeeded" {
		return current, &APIError{Code: "LifecycleFailed", Message: "lifecycle failed / 生命周期操作失败"}
	}
	return current, nil
}

type LifecyclePage struct {
	Items      []*LifecycleTask
	NextCursor *string `json:"next_cursor"`
}

func (b *Box) ListLifecycleTasks(ctx context.Context, filters url.Values) (LifecyclePage, error) {
	if _, e := b.env(); e != nil {
		return LifecyclePage{}, e
	}
	var page LifecyclePage
	_, e := b.s.c.call(ctx, "GET", b.path+"/lifecycle-tasks?"+filters.Encode(), nil, "", "", &page)
	for _, t := range page.Items {
		t.b = b
	}
	return page, e
}
