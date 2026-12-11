//go:build linux

package sandbox

import (
	"errors"
	"io"
	"log/slog"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
)

// The sandbox is irreversible, so it is exercised in a child process: the
// test binary re-executes itself with SANDBOX_CHILD set.
func TestMain(m *testing.M) {
	if os.Getenv("SANDBOX_CHILD") != "" {
		os.Exit(child())
	}
	os.Exit(m.Run())
}

func child() int {
	allowed := os.Getenv("SANDBOX_ALLOWED")
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 10
	}
	port := ln.Addr().(*net.TCPAddr).Port
	rep, err := Apply(Options{
		NoNewPrivs: true, Landlock: true, Seccomp: true, DropCaps: true,
		ReadWrite: []string{allowed}, BindPorts: []int{port},
		Log: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if errors.Is(err, errCgo) {
		return 77
	}
	if err != nil {
		return 11
	}
	// allowed directory: write must work
	if err := os.WriteFile(filepath.Join(allowed, "ok"), []byte("x"), 0o600); err != nil {
		return 12
	}
	if rep.LandlockABI > 0 {
		// everything else is hidden
		if _, err := os.ReadFile("/etc/hostname"); err == nil {
			if _, err2 := os.Stat("/etc/hostname"); err2 == nil {
				return 13
			}
		}
	}
	if rep.Seccomp {
		// execve is blocked
		if err := exec.Command("/bin/true").Run(); err == nil {
			return 14
		}
		if err := syscall.Setuid(0); err == nil && os.Getuid() != 0 {
			return 15
		}
	}
	return 0
}

func TestSandboxInChild(t *testing.T) {
	dir := t.TempDir()
	cmd := exec.Command(os.Args[0], "-test.run=^$")
	cmd.Env = append(os.Environ(), "SANDBOX_CHILD=1", "SANDBOX_ALLOWED="+dir)
	err := cmd.Run()
	code := 0
	if ee, ok := err.(*exec.ExitError); ok {
		code = ee.ExitCode()
	} else if err != nil {
		t.Fatal(err)
	}
	switch code {
	case 0:
	case 77:
		t.Skip("test binary built with cgo; run with CGO_ENABLED=0")
	default:
		t.Fatalf("sandbox child failed with code %d", code)
	}
	if _, err := os.Stat(filepath.Join(dir, "ok")); err != nil {
		t.Fatal("child could not write to allowed dir")
	}
}

func TestFilterShape(t *testing.T) {
	f := buildFilter(false)
	if len(f) < 10 || len(f) > 4096 {
		t.Fatalf("filter length %d", len(f))
	}
	if f[len(f)-1].K != 0x7fff0000 {
		t.Fatal("last instruction must allow")
	}
}
