package sandbox

import (
	"context"
	"encoding/base64"
	"net/url"
	"strconv"
	"time"
)

type ServiceOpts struct {
	Method, Path string
	Headers      map[string]string
	Body         []byte
	Timeout      time.Duration
	Command      RunCommandOpts
}
type ServiceResponse struct {
	Status      int
	Headers     map[string]string
	BodyBase64  string `json:"body_base64"`
	Body        []byte `json:"-"`
	OperationID string `json:"-"`
}

func (b *Box) GetEndpoint(ctx context.Context, port uint16) (map[string]any, error) {
	if _, e := b.env(); e != nil {
		return nil, e
	}
	var out map[string]any
	_, e := b.s.c.call(ctx, "GET", b.path+"/endpoints/"+strconv.Itoa(int(port)), nil, "", "", &out)
	if e != nil {
		return nil, e
	}
	if out["transport"] == "stream" {
		return b.OpenChannel(ctx, port)
	}
	out["url"] = b.s.c.base + "/projects/" + url.PathEscape(b.s.c.project) + b.path + "/services/" + strconv.Itoa(int(port))
	out["headers"] = map[string]string{"Authorization": "Bearer " + b.s.c.token, "X-ASB-Session-ID": b.s.id}
	return out, nil
}
func (b *Box) RequestService(ctx context.Context, port uint16, o ServiceOpts) (*ServiceResponse, error) {
	env, e := b.env()
	if e != nil {
		return nil, e
	}
	if o.Headers == nil {
		o.Headers = map[string]string{}
	}
	if o.Method == "" {
		o.Method = "GET"
	}
	if o.Path == "" {
		o.Path = "/"
	}
	if o.Timeout == 0 {
		o.Timeout = 10 * time.Second
	}
	r, e := b.s.run(ctx, env, obj{"type": "http.request", "http": obj{"port": port, "method": o.Method, "path": o.Path, "headers": o.Headers, "body_base64": base64.StdEncoding.EncodeToString(o.Body), "timeout_ms": o.Timeout.Milliseconds()}}, o.Command)
	if e != nil {
		return nil, e
	}
	r.HTTP.OperationID = r.OperationID
	r.HTTP.Body, e = base64.StdEncoding.DecodeString(r.HTTP.BodyBase64)
	return r.HTTP, e
}
