// Package sandbox confines the running Battlechess server process on Linux.
// (Shared with the arcade launcher, github.com/rom/arcadelauncher.)
//
// It is applied after all listening sockets are open and every file that is
// needed later has been located. Mechanisms, in the order they are applied:
//
//  1. privilege drop to an unprivileged user/group (only when started as root)
//  2. RLIMIT_CORE=0 and PR_SET_DUMPABLE=0 (no core dumps, no ptrace attach)
//  3. PR_SET_NO_NEW_PRIVS on every thread
//  4. Landlock: file system access limited to the given read-only and
//     read-write paths, TCP bind limited to the listening ports, TCP connect
//     forbidden, abstract unix sockets and signals scoped (as far as the
//     kernel's Landlock ABI supports it)
//  5. dropping all capabilities (effective, permitted, inheritable, ambient,
//     and the bounding set when possible) on every thread
//  6. a seccomp-bpf filter, synchronised to all threads, that rejects system
//     calls a web server never needs (module loading, mount, ptrace, bpf,
//     kexec, namespaces, execve, ...)
//
// Go is multi-threaded before main runs, and most of these attributes are
// per thread. The package therefore uses syscall.AllThreadsSyscall (which
// requires CGO_ENABLED=0) for per-thread operations and
// SECCOMP_FILTER_FLAG_TSYNC for seccomp.
package sandbox

import "log/slog"

// Options selects what to apply.
type Options struct {
	// User / Group to switch to when running as root ("" = keep).
	User, Group string

	NoNewPrivs bool
	Landlock   bool
	Seccomp    bool
	DropCaps   bool

	// ReadOnly and ReadWrite are paths (files or directories) that remain
	// accessible under Landlock. Everything else is denied.
	ReadOnly  []string
	ReadWrite []string
	// Execute are files or directories whose programs may be executed (read
	// and execute rights). Only meaningful together with AllowSpawn.
	Execute []string
	// BindPorts are the TCP ports the process may bind (already bound
	// listeners keep working regardless).
	BindPorts []int
	// ConnectPorts are the TCP ports the process may connect to (Landlock
	// ABI >= 4). Everything else is denied.
	ConnectPorts []int

	// AllowSpawn keeps execve/execveat and the Landlock system calls out of
	// the seccomp deny list, so that the process can start (sandboxed) child
	// programs that may confine themselves further. Children inherit the
	// Landlock domain and the seccomp filter, so the rules above must be a
	// superset of what the children need. Signal scoping is not applied
	// (see rules.noSignalScope), so the process can still stop children
	// forked by any of its threads.
	AllowSpawn bool

	// Strict turns "mechanism unavailable" warnings into errors.
	Strict bool

	Log *slog.Logger
}

// Report describes what was actually applied.
type Report struct {
	UserSwitched bool
	NoNewPrivs   bool
	LandlockABI  int // 0 = not applied
	CapsDropped  bool
	Seccomp      bool
}
