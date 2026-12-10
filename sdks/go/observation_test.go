package sandbox

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"sync/atomic"
	"testing"
	"time"
)

func TestOutputsWaitDeadlineDuringHTTP(t *testing.T) {
	for _, phase := range []string{"first headers", "first body", "after snapshot"} {
		t.Run(phase, func(t *testing.T) {
			var requests atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "GET" || r.URL.Path != "/projects/p/operations/op/outputs" {
					t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
				}
				if requests.Add(1) == 1 && phase == "after snapshot" {
					fmt.Fprint(w, `{"status":"pending","items":[{"path":"ready.txt","status":"ready"},{"path":"pending.txt","status":"staged"}]}`)
					return
				}
				if phase == "first body" {
					w.Header().Set("Content-Length", "100")
					w.WriteHeader(http.StatusOK)
					w.(http.Flusher).Flush()
				}
				<-r.Context().Done()
			}))
			defer server.Close()
			client := New("p", "fixture", WithBaseURL(server.URL))
			outputs := Outputs{client, "/operations/op/outputs"}
			ctx, cancel := context.WithTimeout(context.Background(), 400*time.Millisecond)
			defer cancel()
			report, err := outputs.Wait(ctx)
			var timeout *ClientWaitTimeout
			if !errors.As(err, &timeout) {
				t.Fatalf("expected ClientWaitTimeout, got %T: %v", err, err)
			}
			if report.State != "pending" || report.Settled || !reflect.DeepEqual(timeout.Snapshot, report) {
				t.Fatalf("last complete snapshot lost: %#v, %#v", report, timeout.Snapshot)
			}
			wantRequests, wantFiles := int32(1), 0
			if phase == "after snapshot" {
				wantRequests, wantFiles = 2, 2
				if report.Files[0].Status != "ready" || report.Files[1].Status != "staged" {
					t.Fatal("per-file delivery state changed")
				}
			}
			if requests.Load() != wantRequests || len(report.Files) != wantFiles {
				t.Fatalf("unexpected replay or snapshot: requests=%d, report=%#v", requests.Load(), report)
			}
		})
	}
}

func TestOutputsWaitPollingTimeoutAndCancellation(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"status":"pending","items":[{"path":"file","status":"pending"}]}`)
	}))
	defer server.Close()
	outputs := Outputs{New("p", "fixture", WithBaseURL(server.URL)), "/outputs"}
	ctx, cancel := context.WithTimeout(context.Background(), 70*time.Millisecond)
	defer cancel()
	report, err := outputs.Wait(ctx)
	var timeout *ClientWaitTimeout
	if !errors.As(err, &timeout) || len(report.Files) != 1 || report.Files[0].Path != "file" {
		t.Fatalf("polling timeout: %#v %v", report, err)
	}
	ctx, stop := context.WithCancel(context.Background())
	stop()
	report, err = outputs.Wait(ctx)
	if !errors.Is(err, context.Canceled) || errors.As(err, &timeout) || report.Settled {
		t.Fatalf("cancellation became a timeout or a settled report: %#v %v", report, err)
	}
}

func TestOutputsWaitPreservesOtherErrorsAndSettledReports(t *testing.T) {
	for _, code := range []int{http.StatusForbidden, http.StatusOK} {
		t.Run(fmt.Sprint(code), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(code)
				if code == http.StatusOK {
					fmt.Fprint(w, `{"status":"failed","items":[{"path":"missing","status":"missing","required":true},{"path":"ok","status":"ready"}]}`)
				} else {
					fmt.Fprint(w, `{"code":"Forbidden","message":{"en":"denied","zh":"拒绝"}}`)
				}
			}))
			defer server.Close()
			outputs := Outputs{New("p", "fixture", WithBaseURL(server.URL)), "/outputs"}
			report, err := outputs.Wait(context.Background())
			if code == http.StatusOK {
				if err != nil || !report.Settled || report.State != "failed" || len(report.Files) != 2 {
					t.Fatalf("settled report: %#v %v", report, err)
				}
			} else {
				var apiError *APIError
				if !errors.As(err, &apiError) || apiError.Status != code || report.Settled {
					t.Fatalf("API error was replaced: %#v %v", report, err)
				}
			}
		})
	}
}

func TestReleaseWaitDeadlineDuringHTTPKeepsReceipt(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
	}))
	defer server.Close()
	b := box(New("p", "fixture", WithBaseURL(server.URL)).Session("session"), "original")
	release := &Release{State: "pending", b: b}
	ctx, cancel := context.WithTimeout(context.Background(), 400*time.Millisecond)
	defer cancel()
	_, err := release.Wait(ctx)
	var timeout *ClientWaitTimeout
	if !errors.As(err, &timeout) || timeout.SandboxID != b.ID || timeout.Snapshot != release {
		t.Fatalf("release deadline lost its original receipt: %T %v", err, err)
	}
}

func TestOutputsWaitHTTPTransportErrorAndCancellation(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
	}))
	client := New("p", "fixture", WithBaseURL(server.URL))
	server.Close()
	report, err := (Outputs{client, "/outputs"}).Wait(context.Background())
	var transportError *url.Error
	if !errors.As(err, &transportError) || report.Settled {
		t.Fatalf("transport error was replaced: %T %v", err, err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cancel()
		<-r.Context().Done()
	}))
	defer server.Close()
	report, err = (Outputs{New("p", "fixture", WithBaseURL(server.URL)), "/outputs"}).Wait(ctx)
	var timeout *ClientWaitTimeout
	if !errors.Is(err, context.Canceled) || errors.As(err, &timeout) || report.Settled {
		t.Fatalf("in-flight cancellation became a timeout: %#v %v", report, err)
	}
}

func TestOutputsWaitDoesNotMislabelPerRequestTimeout(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
	}))
	defer server.Close()
	client := New("p", "fixture", WithBaseURL(server.URL))
	client.http.Timeout = 20 * time.Millisecond
	report, err := (Outputs{client, "/outputs"}).Wait(context.Background())
	var transportError *url.Error
	var timeout *ClientWaitTimeout
	if !errors.As(err, &transportError) || !transportError.Timeout() || errors.As(err, &timeout) || report.Settled {
		t.Fatalf("per-request transport timeout became an observation deadline: %T %v", err, err)
	}
}
