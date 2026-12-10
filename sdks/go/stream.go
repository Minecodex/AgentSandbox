package sandbox

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// StreamOutput observes the original operation. Cancelling ctx closes this reader.
func (h *Pending) StreamOutput(ctx context.Context, cursor int64, accept func(string, json.RawMessage) error) error {
	req, e := http.NewRequestWithContext(ctx, "GET", h.c.base+"/projects/"+url.PathEscape(h.c.project)+"/operations/"+url.PathEscape(h.ID)+"/output", nil)
	if e != nil {
		return e
	}
	req.Header.Set("Authorization", "Bearer "+h.c.token)
	req.Header.Set("Last-Event-ID", strconv.FormatInt(cursor, 10))
	r, e := h.c.http.Do(req)
	if e != nil {
		return e
	}
	defer r.Body.Close()
	if r.StatusCode != 200 {
		return fmt.Errorf("output stream: HTTP %d", r.StatusCode)
	}
	scan := bufio.NewScanner(r.Body)
	scan.Buffer(make([]byte, 4096), 1024*1024)
	event := "message"
	for scan.Scan() {
		line := scan.Text()
		if strings.HasPrefix(line, "event:") {
			event = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
		}
		if strings.HasPrefix(line, "data:") {
			if err := accept(event, json.RawMessage(strings.TrimSpace(strings.TrimPrefix(line, "data:")))); err != nil {
				return err
			}
			if event == "end" {
				return nil
			}
		}
	}
	return scan.Err()
}
