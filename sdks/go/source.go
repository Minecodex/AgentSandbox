package sandbox

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
)

func (s *Session) source(ctx context.Context, src WorkspaceSource) (obj, error) {
	if src.Kind == "inPlace" {
		return obj{"kind": "inPlace", "directory": src.Directory}, nil
	}
	if src.SourceID != "" {
		return obj{"kind": src.Kind, "source_id": src.SourceID}, nil
	}
	root := src.Directory
	git := func(args ...string) ([]byte, error) {
		return exec.CommandContext(ctx, "git", append([]string{"-C", root}, args...)...).Output()
	}
	var commit string
	var names []byte
	var err error
	if src.Kind == "git" {
		if (len(src.Commit) != 40 && len(src.Commit) != 64) || strings.Trim(src.Commit, "0123456789abcdef") != "" {
			return nil, errors.New("full commit required")
		}
		root, err = os.MkdirTemp("", "agentsandbox-source-")
		if err != nil {
			return nil, err
		}
		defer os.RemoveAll(root)
		if _, err = git("clone", "--no-checkout", "--", src.Repository, "."); err != nil {
			return nil, err
		}
		commit = src.Commit
		names, err = git("ls-tree", "-r", "-z", commit)
	} else if src.Kind == "worktree" {
		var b []byte
		b, err = git("rev-parse", "HEAD")
		if err != nil {
			return nil, err
		}
		commit = strings.TrimSpace(string(b))
		names, err = git("ls-files", "--stage", "-z")
	} else {
		return nil, errors.New("unknown source kind")
	}
	if err != nil {
		return nil, err
	}
	files := []obj{}
	paths := []string{}
	permissions := map[string]uint64{}
	for _, row := range strings.Split(string(names), "\x00") {
		if row == "" {
			continue
		}
		header, name, ok := strings.Cut(row, "\t")
		fields := strings.Fields(header)
		if !ok || len(fields) == 0 || (fields[0] != "100644" && fields[0] != "100755") {
			return nil, errors.New("unsupported Git entry")
		}
		mode, _ := strconv.ParseUint(fields[0], 8, 32)
		permissions[name] = mode & 0777
		paths = append(paths, name)
	}
	if len(src.IncludeUntracked) > 0 {
		b, e := git("ls-files", "--others", "--exclude-standard", "-z")
		if e != nil {
			return nil, e
		}
		allowed := map[string]bool{}
		for _, n := range strings.Split(string(b), "\x00") {
			allowed[n] = true
		}
		for _, n := range src.IncludeUntracked {
			if !allowed[n] {
				return nil, errors.New("invalid untracked path")
			}
			paths = append(paths, n)
		}
	}
	sort.Strings(paths)
	total := 0
	for _, n := range paths {
		if n == "" {
			continue
		}
		if !filepath.IsLocal(n) {
			return nil, errors.New("invalid path")
		}
		var b []byte
		mode, known := permissions[n]
		if !known {
			mode = 0644
		}
		if src.Kind == "git" {
			b, err = git("show", commit+":"+n)
		} else {
			f := filepath.Join(root, n)
			var st os.FileInfo
			st, err = os.Lstat(f)
			if os.IsNotExist(err) {
				continue
			}
			if err != nil || !st.Mode().IsRegular() {
				return nil, errors.New("unsupported source entry")
			}
			full, e := filepath.EvalSymlinks(f)
			if e != nil {
				return nil, e
			}
			base, _ := filepath.Abs(root)
			abs, _ := filepath.Abs(full)
			rel, e := filepath.Rel(base, abs)
			if e != nil || !filepath.IsLocal(rel) {
				return nil, errors.New("outside source")
			}
			if runtime.GOOS != "windows" {
				mode = uint64(st.Mode().Perm())
			}
			b, err = os.ReadFile(f)
		}
		if err != nil {
			return nil, err
		}
		total += len(b)
		if total > 16<<20 || len(files) >= 2048 {
			return nil, errors.New("source limit")
		}
		h := sha256.Sum256(b)
		files = append(files, obj{"mode": mode, "path": n, "base64": base64.StdEncoding.EncodeToString(b), "sha256": hex.EncodeToString(h[:])})
	}
	var data struct {
		ID string `json:"source_id"`
	}
	_, err = s.c.call(ctx, "POST", "/workspace-sources", obj{"session_id": s.id, "base_commit": commit, "files": files}, "", "", &data)
	return obj{"kind": src.Kind, "source_id": data.ID}, err
}
