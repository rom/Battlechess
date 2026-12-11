# Battlechess – security

Battlechess is a small public web service: a static client plus one
endpoint that accepts writes (score submissions). The hardening goal is
that even a remote code execution bug in the server could not read other
files, reach other hosts, start programs or keep a foothold – and that the
browser side cannot be framed, injected into or abused for cross-site
requests.

```
 layer      mechanism
 browser    strict CSP · frame-ancestors · same-origin score API · no third-party content
 HTTP       timeouts · body limit · rate limit · strict JSON · plausibility checks
 process    Landlock (fs + net) · seccomp · capabilities dropped · no_new_privs · user switch
 service    systemd sandboxing (ProtectSystem=strict, empty CapabilityBoundingSet, SocketBindAllow, …)
 MAC        SELinux battlechess_t  ·  AppArmor profile battlechess
```

## Browser

Every response carries:

- `Content-Security-Policy: default-src 'self'; script-src 'self';
  style-src 'self'; img-src 'self' data: blob:; font-src 'self';
  media-src 'self' blob:; connect-src 'self'; worker-src 'self';
  manifest-src 'self'; object-src 'none'; base-uri 'none';
  form-action 'self'; frame-ancestors <configured>` – no inline scripts or
  styles, no `eval`, nothing loaded from other origins;
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`,
  `Cross-Origin-Resource-Policy: same-origin`, a
  `Permissions-Policy` that turns off camera, microphone, geolocation,
  payment, USB and serial, and `X-Permitted-Cross-Domain-Policies: none`;
- `X-Frame-Options: DENY` when `frameAncestors` is `'none'`;
- `Strict-Transport-Security` when TLS and `hstsMaxAge` are set.

The client builds its DOM with `textContent`/element APIs only (no
`innerHTML` with data), so player names cannot inject markup. Exit messages
to the arcade launcher are posted only to the launcher's own origin.

## HTTP

- Read-header, read, write and idle timeouts (slowloris).
- Static files are served from memory; only `GET`/`HEAD`; no directory
  listings; unknown `/api/` paths answer 404 JSON.
- `POST /api/scores`: `application/json` only, `Origin` must match `Host`,
  `Sec-Fetch-Site` must be same-origin, body ≤ `maxBodyBytes` (4 KiB),
  unknown fields rejected, per-client rate limit (`score-rate`), names
  restricted to letters, digits, spaces and `-_.`.
- Plausibility checks bound what a forged submission can claim: the score
  cap per cleared level, at least ten seconds per level, a won run must be
  at level 40. A determined player can still submit a fake but plausible
  score – the top 10 is a game feature, not an authenticated record.
- `X-Forwarded-For` is ignored unless the peer is in `trustedProxies` (or
  `trustProxyHeaders` is set), and then read from the right.
- TLS 1.2+ (1.3 with `tls-min-version 1.3`), only AEAD cipher suites with
  forward secrecy for TLS 1.2; certificates reload on `SIGHUP` without dropping
  connections.

## Process sandbox (Linux)

After its listening sockets are open, the server confines itself
(`internal/sandbox`, shared with the arcade launcher):

1. **User switch** – started as root, it switches to `battlechess`
   (`-user`, `-group`) and clears supplementary groups.
2. **no_new_privs** – no privilege gain through exec of setuid binaries.
3. **Landlock** (ABI 1–7, whatever the kernel supports):
   - files: read-only access to the certificate directories and the ACME
     webroot, read-write access to the data directory, **nothing else** –
     no access to `/etc`, `/home`, `/proc` of others, and no execute right
     anywhere;
   - network (ABI ≥ 4): no TCP `bind` or `connect` at all – the already
     open listeners keep working, but no new port can be opened and no
     outbound connection made;
   - scopes (ABI ≥ 6): no abstract UNIX sockets or signals to processes
     outside the sandbox.
4. **Capabilities** – all dropped from the effective, permitted,
   inheritable, ambient and bounding sets (also `CAP_NET_BIND_SERVICE`,
   once port 80/443 is bound).
5. **seccomp** – a BPF filter applied to all threads (TSYNC) denies with
   `EPERM`: `execve`/`execveat`, `ptrace`, `process_vm_*`, `kcmp`,
   `pidfd_getfd`, module loading, `kexec`, `reboot`, `mount` and the new
   mount API, `chroot`, `pivot_root`, `unshare`, `setns`, `bpf`,
   `perf_event_open`, `userfaultfd`, the keyring, `io_uring`,
   `open_by_handle_at`, `acct`, `quotactl`, `swapon/off`, `syslog`, NUMA
   memory policy calls, clock and host name changes, every identity change
   (`set*uid`, `set*gid`, `setgroups`, `capset`, `personality`) and further
   Landlock or seccomp changes.

Mechanisms the kernel lacks are skipped with a log line; with
`-sandbox-strict` the server refuses to start instead. The log shows what
was applied:

```
msg="sandbox applied" userSwitched=false noNewPrivs=true landlockABI=7 capsDropped=true seccomp=true
```

The binary is built with `CGO_ENABLED=0` (static, no libc), which the
sandbox needs to apply Landlock and seccomp to every thread.

## systemd

`deploy/systemd/battlechess.service` adds an outer layer (check it with
`systemd-analyze security battlechess.service`):

- dedicated user, `StateDirectory`, `UMask=0077`;
- `CapabilityBoundingSet=` (empty), `NoNewPrivileges`,
  `SecureBits=noroot-locked`;
- `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`, `PrivateDevices`,
  `ProtectProc=invisible`, `ProcSubset=pid`, `ReadWritePaths` only for the
  state directory, `NoExecPaths=/` with `ExecPaths` only for the binary;
- `ProtectKernel*`, `ProtectControlGroups`, `ProtectClock`,
  `ProtectHostname`, `LockPersonality`, `MemoryDenyWriteExecute`,
  `RestrictRealtime`, `RestrictSUIDSGID`, `RemoveIPC`, `PrivateUsers`,
  `PrivateIPC`, `RestrictNamespaces`;
- `RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX`,
  `SocketBindDeny=any` with `SocketBindAllow` for the configured ports;
- `SystemCallFilter=@system-service` minus privileged groups,
  `SystemCallArchitectures=native`;
- resource limits (`MemoryMax`, `TasksMax`, `CPUQuota`, `LimitNOFILE`,
  no core dumps).

## SELinux

`deploy/selinux/battlechess.te` defines `battlechess_t`, entered from
`init_t` through `battlechess_exec_t`. It may bind `battlechess_port_t`
and the HTTP ports, read `battlechess_etc_t` and `battlechess_cert_t`
(and Let's Encrypt `cert_t`), and manage `battlechess_var_lib_t`. It has
no execute permission and no `name_connect`, and a `neverallow` keeps the
configuration read-only.

```bash
sudo deploy/selinux/build.sh 8080
```

```bash
ps -eZ | grep battlechess_t
```

## AppArmor

`deploy/apparmor/usr.local.bin.battlechess` allows the configuration and
certificates read-only, the state directory read-write and denies execution,
`ptrace` and mounts. The installer loads it when AppArmor is active.

## Reporting

Please report vulnerabilities privately to the repository owner (GitHub
security advisories) rather than in a public issue.
