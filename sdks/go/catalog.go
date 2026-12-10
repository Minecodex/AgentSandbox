package sandbox

import (
	"context"
	"net/url"
)

type CatalogPage struct {
	Items      []map[string]any
	NextCursor *string `json:"next_cursor"`
}

func (c *Client) ListEnvironments(ctx context.Context, filters url.Values) (CatalogPage, error) {
	var out CatalogPage
	_, e := c.call(ctx, "GET", "/environments?"+filters.Encode(), nil, "", "", &out)
	return out, e
}
func (c *Client) ListTemplates(ctx context.Context, filters url.Values) (CatalogPage, error) {
	var out CatalogPage
	_, e := c.call(ctx, "GET", "/templates?"+filters.Encode(), nil, "", "", &out)
	return out, e
}
func (c *Client) GetTemplate(ctx context.Context, id string) (map[string]any, error) {
	var out map[string]any
	_, e := c.call(ctx, "GET", "/templates/"+url.PathEscape(id), nil, "", "", &out)
	return out, e
}
func (c *Client) PublishTemplate(ctx context.Context, name string, spec map[string]any) (map[string]any, error) {
	var out map[string]any
	_, e := c.call(ctx, "POST", "/templates", obj{"name": name, "spec": spec}, "", "", &out)
	return out, e
}
func (c *Client) DeleteTemplate(ctx context.Context, id string) error {
	var out map[string]any
	_, e := c.call(ctx, "DELETE", "/templates/"+url.PathEscape(id), nil, "", "", &out)
	return e
}
