//go:build linux

package sandbox

import (
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"syscall"
	"unsafe"

	"golang.org/x/sys/unix"
)

// errCgo is returned when the binary was built with cgo: per-thread
// security attributes then cannot be applied to all threads.
var errCgo = errors.New("this binary was built with cgo; rebuild with CGO_ENABLED=0 to use the sandbox " +
	"(or disable it with -sandbox=false)")

// Apply confines the process according to opts.
func Apply(opts Options) (Report, error) {
	var rep Report
	log := opts.Log
	if log == nil {
		log = slog.Default()
	}
	soft := func(what string, err error) error {
		if opts.Strict {
			return fmt.Errorf("%s: %w", what, err)
		}
		log.Warn("sandbox: mechanism not applied", "mechanism", what, "err", err)
		return nil
	}

	// Resolve paths before dropping privileges (lookups may need files that
	// become inaccessible later).
	ro := resolvePaths(opts.ReadOnly, log)
	rw := resolvePaths(opts.ReadWrite, log)
	ex := resolvePaths(opts.Execute, log)

	if opts.User != "" && os.Geteuid() == 0 {
		if err := switchUser(opts.User, opts.Group); err != nil {
			return rep, fmt.Errorf("switching to user %q: %w", opts.User, err)
		}
		rep.UserSwitched = true
	} else if opts.User != "" {
		log.Info("sandbox: not running as root, user switch skipped", "user", opts.User)
	}

	_ = unix.Setrlimit(unix.RLIMIT_CORE, &unix.Rlimit{Cur: 0, Max: 0})
	// PR_SET_DUMPABLE is process wide (mm attribute).
	_ = unix.Prctl(unix.PR_SET_DUMPABLE, 0, 0, 0, 0)

	if opts.NoNewPrivs || opts.Landlock || opts.Seccomp {
		if _, _, e := syscall.AllThreadsSyscall6(unix.SYS_PRCTL, unix.PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0, 0); e != 0 {
			if e == syscall.ENOTSUP {
				return rep, errCgo
			}
			return rep, fmt.Errorf("PR_SET_NO_NEW_PRIVS: %w", e)
		}
		rep.NoNewPrivs = true
	}

	if opts.Landlock {
		abi, err := applyLandlock(rules{ro: ro, rw: rw, exec: ex, bind: opts.BindPorts, connect: opts.ConnectPorts, noSignalScope: opts.AllowSpawn}, log)
		if err != nil {
			if err := soft("landlock", err); err != nil {
				return rep, err
			}
		} else {
			rep.LandlockABI = abi
		}
	}

	if opts.DropCaps {
		if err := dropCapabilities(); err != nil {
			if err := soft("capabilities", err); err != nil {
				return rep, err
			}
		} else {
			rep.CapsDropped = true
		}
	}

	if opts.Seccomp {
		if err := applySeccomp(opts.AllowSpawn); err != nil {
			if err := soft("seccomp", err); err != nil {
				return rep, err
			}
		} else {
			rep.Seccomp = true
		}
	}
	return rep, nil
}

// resolvePaths returns cleaned absolute paths, adding symlink targets so that
// Landlock (which checks the resolved path) also covers them.
func resolvePaths(in []string, log *slog.Logger) []string {
	seen := map[string]bool{}
	var out []string
	add := func(p string) {
		if p != "" && !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	for _, p := range in {
		if p == "" {
			continue
		}
		abs, err := filepath.Abs(p)
		if err != nil {
			continue
		}
		if _, err := os.Stat(abs); err != nil {
			log.Debug("sandbox: path skipped", "path", abs, "err", err)
			continue
		}
		add(abs)
		if r, err := filepath.EvalSymlinks(abs); err == nil && r != abs {
			add(r)
		}
	}
	return out
}

func switchUser(name, group string) error {
	u, err := user.Lookup(name)
	if err != nil {
		return err
	}
	uid, err := strconv.Atoi(u.Uid)
	if err != nil {
		return err
	}
	gid, err := strconv.Atoi(u.Gid)
	if err != nil {
		return err
	}
	if group != "" {
		g, err := user.LookupGroup(group)
		if err != nil {
			return err
		}
		if gid, err = strconv.Atoi(g.Gid); err != nil {
			return err
		}
	}
	if uid == 0 {
		return errors.New("refusing to 'switch' to uid 0")
	}
	// Since Go 1.16 these apply to all threads.
	if err := syscall.Setgroups([]int{}); err != nil {
		return err
	}
	if err := syscall.Setgid(gid); err != nil {
		return err
	}
	if err := syscall.Setuid(uid); err != nil {
		return err
	}
	if os.Getuid() != uid || os.Geteuid() != uid {
		return errors.New("uid change did not take effect")
	}
	if err := syscall.Setuid(0); err == nil {
		return errors.New("regained root after switching user")
	}
	return nil
}

func dropCapabilities() error {
	// Ambient capabilities first (needs no privilege).
	_, _, _ = syscall.AllThreadsSyscall6(unix.SYS_PRCTL, unix.PR_CAP_AMBIENT, unix.PR_CAP_AMBIENT_CLEAR_ALL, 0, 0, 0, 0)
	// Bounding set: requires CAP_SETPCAP; stop at the first EPERM.
	for c := 0; c <= 63; c++ {
		if r, _ := capbsetRead(c); r < 0 {
			break // past the last capability the kernel knows
		}
		if _, _, e := syscall.AllThreadsSyscall(unix.SYS_PRCTL, unix.PR_CAPBSET_DROP, uintptr(c), 0); e != 0 {
			break
		}
	}
	hdr := unix.CapUserHeader{Version: unix.LINUX_CAPABILITY_VERSION_3}
	var data [2]unix.CapUserData
	if _, _, e := syscall.AllThreadsSyscall(unix.SYS_CAPSET, uintptr(unsafe.Pointer(&hdr)), uintptr(unsafe.Pointer(&data[0])), 0); e != 0 {
		return fmt.Errorf("capset: %w", e)
	}
	return nil
}

func capbsetRead(c int) (int, error) {
	r, _, e := unix.Syscall6(unix.SYS_PRCTL, unix.PR_CAPBSET_READ, uintptr(c), 0, 0, 0, 0)
	if e != 0 {
		return -1, e
	}
	return int(r), nil
}
