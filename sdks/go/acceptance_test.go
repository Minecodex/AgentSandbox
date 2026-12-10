package sandbox

import (
	"bytes"
	"context"
	"encoding/base64"
	"os"
	"testing"
	"time"
)

func TestLive(t *testing.T) {
	url := os.Getenv("ASB_TEST_URL")
	if url == "" {
		t.Skip("requires isolated control plane")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()
	client := New("acceptance", os.Getenv("ASB_TEST_TOKEN"), WithBaseURL(url))
	exec, err := client.Session("go-sdk", WithSessionLabels([]Label{{Key: "title", Value: "Go SDK"}})).RunOnce(ctx, []string{"sh", "-c", "echo go-output > result.txt; echo failed >&2; exit 7"}, RunOnceOpts{Environment: Options{ManagerID: "test-docker", Image: os.Getenv("ASB_TEST_IMAGE"), CPU: .25, MemoryGiB: .125, DiskGiB: 1}, Command: RunCommandOpts{Outputs: []OutputSpec{{Path: "missing.txt", Required: true}, {Path: "result.txt", Required: true}}}})
	if err != nil {
		t.Fatal(err)
	}
	if exec.ExitCode == nil || *exec.ExitCode != 7 || exec.Error == nil || exec.Error.Source != "executor" || len(exec.Logs.Stderr) == 0 {
		t.Fatalf("unexpected execution %#v", exec)
	}
	report, err := exec.Outputs.Wait(ctx)
	if err != nil || report.State != "failed" || !report.Settled {
		t.Fatalf("outputs %v %v", report, err)
	}
	f, err := exec.Outputs.Download(ctx, "result.txt")
	if err != nil || string(f.Bytes) != "go-output\n" {
		t.Fatalf("download %v %v", f, err)
	}
	session := client.Session("go-workspace")
	b, e := session.CreateContainer(ctx, Options{ManagerID: "test-docker", Image: os.Getenv("ASB_TEST_IMAGE"), CPU: .25, MemoryGiB: .125, DiskGiB: 1})
	if e != nil {
		t.Fatal(e)
	}
	defer func() {
		r, e := b.Destroy(ctx)
		if e != nil {
			t.Error(e)
			return
		}
		if _, e = r.Wait(ctx); e != nil {
			t.Error(e)
		}
	}()
	copy, e := client.Session("go-second").Connect(ctx, b.ID)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = copy.PatchMetadata(ctx, map[string]*string{"team": String("go")}); e != nil {
		t.Fatal(e)
	}
	if _, e = copy.Files.WriteText(ctx, "notes.md", "go"); e != nil {
		t.Fatal(e)
	}
	opts := RunCommandOpts{IdempotencyKey: b.ID, Traceparent: "00-0123456789abcdef0123456789abcdef-76543210abcdef01-01"}
	first, e := copy.Commands.Run(ctx, []string{"cat", "notes.md"}, opts)
	if e != nil {
		t.Fatal(e)
	}
	again, e := copy.Commands.Run(ctx, []string{"cat", "notes.md"}, opts)
	if e != nil || again.OperationID != first.OperationID {
		t.Fatalf("identity: %v", e)
	}
	if _, e = copy.Commands.Run(ctx, []string{"echo", "changed"}, opts); e == nil {
		t.Fatal("changed request accepted")
	}
	if _, e = copy.Files.Mkdir(ctx, "native/deep", FilesystemOpts{Parents: true}); e != nil {
		t.Fatal(e)
	}
	if _, e = copy.Files.WriteFiles(ctx, []WriteEntry{{Path: "native/deep/a.txt", Data: []byte("a")}, {Path: "native/deep/b.txt", Data: []byte{0, 255, 1}}}, RunCommandOpts{IdempotencyKey: b.ID + "-batch"}); e != nil {
		t.Fatal(e)
	}
	listing, e := copy.Files.Search(ctx, "native", "*.txt")
	if e != nil || len(listing.Entries) != 2 {
		t.Fatalf("files search %v", e)
	}
	limit := uint64(1)
	part, e := copy.Files.ReadBytes(ctx, "native/deep/b.txt", FilesystemOpts{Offset: 1, Limit: &limit})
	if e != nil || len(part) != 1 || part[0] != 255 {
		t.Fatalf("ranged binary %v", e)
	}
	if _, e = copy.Files.Rename(ctx, "native/deep/a.txt", "native/deep/c.txt"); e != nil {
		t.Fatal(e)
	}
	if _, e = copy.Files.Chmod(ctx, "native/deep/c.txt", 0o755); e != nil {
		t.Fatal(e)
	}
	stat, e := copy.Files.Stat(ctx, "native/deep/c.txt")
	if e != nil || stat.Mode == nil || *stat.Mode != 0o755 {
		t.Fatalf("permissions %v", e)
	}
	env, e := copy.Commands.Run(ctx, []string{"sh", "-c", "printf \"$CUSTOM\""}, RunCommandOpts{Envs: map[string]string{"CUSTOM": "go"}})
	if e != nil || env.Logs.Stdout[0].Text != "go" {
		t.Fatalf("command env %v", e)
	}
	paused, e := copy.Pause(ctx)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = paused.Wait(ctx); e != nil {
		t.Fatal(e)
	}
	resumed, e := copy.Resume(ctx)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = resumed.Wait(ctx); e != nil {
		t.Fatal(e)
	}
	snapshot, e := copy.CreateSnapshot(ctx, "go-native")
	if e != nil {
		t.Fatal(e)
	}
	if _, e = snapshot.Wait(ctx); e != nil {
		t.Fatal(e)
	}
	if _, e = client.GetTemplate(ctx, snapshot.TaskID); e != nil {
		t.Fatal(e)
	}
	if e = client.DeleteTemplate(ctx, snapshot.TaskID); e != nil {
		t.Fatal(e)
	}
	if _, e = copy.Renew(ctx, time.Minute); e != nil {
		t.Fatal(e)
	}
	if _, e = copy.GetMetrics(ctx); e != nil {
		t.Fatal(e)
	}
	fixture, e := os.ReadFile(os.Getenv("ASB_HTTP_FIXTURE"))
	if e != nil {
		t.Fatal(e)
	}
	mode := uint32(0o755)
	if _, e = copy.Files.WriteBytes(ctx, "native-server", fixture, FilesystemOpts{Mode: &mode}); e != nil {
		t.Fatal(e)
	}
	server, e := copy.Commands.Run(ctx, []string{"./native-server", "8080"}, RunCommandOpts{Background: true})
	if e != nil {
		t.Fatal(e)
	}
	response, e := copy.RequestService(ctx, 8080, ServiceOpts{Path: "/health"})
	if e != nil || string(response.Body) != "harness-ok" {
		t.Fatalf("service %v", e)
	}
	if _, e = copy.GetEndpoint(ctx, 8080); e != nil {
		t.Fatal(e)
	}
	terminal, e := copy.OpenTerminal(ctx, []string{"sh", "-c", "test -t 0 && printf go-pty; sleep 20"})
	if e != nil {
		t.Fatal(e)
	}
	channel, e := terminal.Connect(ctx, 0, false)
	if e != nil {
		t.Fatal(e)
	}
	var terminalOut []byte
	for !bytes.Contains(terminalOut, []byte("go-pty")) {
		v, e := channel.Next(ctx)
		if e != nil {
			t.Fatal(e)
		}
		if data, ok := v["data_base64"].(string); ok {
			decoded, e := base64.StdEncoding.DecodeString(data)
			if e != nil {
				t.Fatal(e)
			}
			terminalOut = append(terminalOut, decoded...)
		}
	}
	channel.Disconnect()
	if e = terminal.Close(ctx); e != nil {
		t.Fatal(e)
	}
	if e = copy.Commands.Interrupt(ctx, server.ID); e != nil {
		t.Fatal(e)
	}
	for i := 0; i < 70; i++ {
		v, e := copy.Commands.GetCommandStatus(ctx, server.ID)
		if e != nil {
			t.Fatal(e)
		}
		if !v.Running {
			break
		}
		time.Sleep(150 * time.Millisecond)
	}
	if _, e = copy.Files.Remove(ctx, "native", FilesystemOpts{Recursive: true}); e != nil {
		t.Fatal(e)
	}
	id, e := copy.Commands.CreateSession(ctx, "/workspace")
	if e != nil {
		t.Fatal(e)
	}
	if _, e = copy.Commands.RunInSession(ctx, id, "export AGENT=go"); e != nil {
		t.Fatal(e)
	}
	out, e := copy.Commands.RunInSession(ctx, id, "echo \"$AGENT\"")
	if e != nil || out.Logs.Stdout[0].Text != "go" {
		t.Fatalf("shell: %v", e)
	}
	if e = copy.Commands.DeleteSession(ctx, id); e != nil {
		t.Fatal(e)
	}
	bg, e := copy.Commands.Run(ctx, []string{"sleep", "25"}, RunCommandOpts{Background: true})
	if e != nil {
		t.Fatal(e)
	}
	original, e := copy.Commands.GetCommandStatus(ctx, bg.ID)
	if e != nil || !original.Running {
		t.Fatalf("background: %v", e)
	}
	if e = copy.Commands.Interrupt(ctx, bg.ID); e != nil {
		t.Fatal(e)
	}

	defaults := New("sdk-defaults", os.Getenv("ASB_DEFAULTS_TOKEN"), WithBaseURL(url))
	imported, e := defaults.Session("go-source").CreateContainer(ctx, Options{CPU: .125, WorkspaceSource: WorkspaceSource{Kind: "git", Repository: os.Getenv("ASB_SOURCE_PATH"), Commit: os.Getenv("ASB_SOURCE_COMMIT")}})
	if e != nil {
		t.Fatal(e)
	}
	defer func() {
		receipt, e := imported.Destroy(ctx)
		if e != nil {
			t.Error(e)
			return
		}
		if _, e = receipt.Wait(ctx); e != nil {
			t.Error(e)
		}
	}()
	var actual struct {
		Resources struct {
			Memory float64 `json:"memory_gib"`
			Disk   float64 `json:"disk_gib"`
		}
	}
	if _, e = defaults.call(ctx, "GET", "/environments/"+imported.ID, nil, "", "", &actual); e != nil {
		t.Fatal(e)
	}
	if actual.Resources.Memory != .15 || actual.Resources.Disk != 2 {
		t.Fatal("Project defaults were replaced")
	}
	result, e := imported.Commands.Run(ctx, []string{"./run.sh"})
	if e != nil || result.ExitCode == nil || *result.ExitCode != 0 || result.Logs.Stdout[0].Text != "SDK-SOURCE" {
		t.Fatalf("Imported Git executable: %v", e)
	}

}
