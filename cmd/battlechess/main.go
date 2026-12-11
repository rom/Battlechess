// Command battlechess serves the Battlechess web game.
//
//	battlechess [-config FILE] [-listen ADDR] [-port N] [-data-dir DIR] [options]
//
// Run "battlechess -h" for every option. See docs/USAGE.md.
package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"

	"github.com/rom/battlechess/internal/config"
	"github.com/rom/battlechess/internal/sandbox"
	"github.com/rom/battlechess/internal/scores"
	"github.com/rom/battlechess/internal/server"
	"github.com/rom/battlechess/web"
)

var version = "dev"

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "battlechess:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	cfg := config.Default()
	fs := flag.NewFlagSet("battlechess", flag.ContinueOnError)
	cfgPath := fs.String("config", os.Getenv("BATTLECHESS_CONFIG"), "JSON configuration file (env BATTLECHESS_CONFIG)")
	check := fs.Bool("check-config", false, "validate the configuration and exit")
	printCfg := fs.Bool("print-config", false, "print the effective configuration as JSON and exit")
	showVersion := fs.Bool("version", false, "print the version and exit")
	flags := config.Register(fs, &cfg)
	fs.Usage = func() {
		fmt.Fprintf(fs.Output(), "Battlechess %s: chess where every capture is a fight.\n\nUsage: battlechess [options]\n\n", version)
		fmt.Fprintln(fs.Output(), "Precedence: defaults < -config file < BATTLECHESS_* environment < flags.")
		fmt.Fprintln(fs.Output(), "Every flag has an environment variable: -data-dir -> BATTLECHESS_DATA_DIR.\n\nOptions:")
		fs.PrintDefaults()
	}
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if fs.NArg() > 0 {
		return fmt.Errorf("unexpected arguments: %v", fs.Args())
	}
	if *showVersion {
		fmt.Println("battlechess", version)
		return nil
	}

	// defaults < file < env < flags
	snap := flags.Snapshot()
	cfg = config.Default()
	if *cfgPath != "" {
		if err := config.Load(*cfgPath, &cfg); err != nil {
			return err
		}
	}
	if err := flags.ApplyEnv(os.LookupEnv); err != nil {
		return err
	}
	if err := flags.ApplyFlags(snap); err != nil {
		return err
	}
	if err := cfg.Validate(); err != nil {
		return fmt.Errorf("invalid configuration:\n%w", err)
	}
	if *printCfg {
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(cfg)
	}
	if *check {
		fmt.Println("configuration OK")
		return nil
	}

	log := newLogger(cfg.LogLevel, cfg.LogFormat)
	slog.SetDefault(log)
	server.Version = version

	dataDir, err := filepath.Abs(cfg.DataDir)
	if err != nil {
		return err
	}
	// Open listeners and files first; the sandbox then hides the rest.
	store, err := scores.Open(dataDir, cfg.Scores.MaxEntries)
	if err != nil {
		return fmt.Errorf("data directory: %w", err)
	}
	srv, err := server.New(&cfg, web.FS(), store, log)
	if err != nil {
		return err
	}

	ln, err := net.Listen("tcp", cfg.Addr())
	if err != nil {
		return err
	}
	var certs *server.CertReloader
	if cfg.TLS.Enabled {
		if certs, err = server.NewCertReloader(cfg.TLS.CertFile, cfg.TLS.KeyFile); err != nil {
			return err
		}
		ln = tls.NewListener(ln, server.TLSConfig(cfg.TLS.MinVersion, certs))
	}
	var redirectLn net.Listener
	if cfg.TLS.Enabled && cfg.TLS.RedirectHTTPPort > 0 {
		if redirectLn, err = net.Listen("tcp", net.JoinHostPort(cfg.Listen, strconv.Itoa(cfg.TLS.RedirectHTTPPort))); err != nil {
			return err
		}
	}

	if cfg.Sandbox.Enabled {
		opts := sandbox.Options{
			User: cfg.Sandbox.User, Group: cfg.Sandbox.Group,
			NoNewPrivs: cfg.Sandbox.NoNewPrivs, Landlock: cfg.Sandbox.Landlock,
			Seccomp: cfg.Sandbox.Seccomp, DropCaps: cfg.Sandbox.DropCapabilities,
			Strict: cfg.Sandbox.Strict, Log: log,
			ReadWrite: []string{dataDir},
		}
		if cfg.TLS.Enabled {
			// directories, so that certificates replaced by rename are found
			opts.ReadOnly = append(opts.ReadOnly, filepath.Dir(cfg.TLS.CertFile), filepath.Dir(cfg.TLS.KeyFile))
		}
		if cfg.TLS.ACMEWebroot != "" {
			opts.ReadOnly = append(opts.ReadOnly, cfg.TLS.ACMEWebroot)
		}
		rep, err := sandbox.Apply(opts)
		if err != nil {
			return fmt.Errorf("sandbox: %w", err)
		}
		log.Info("sandbox applied", "userSwitched", rep.UserSwitched, "noNewPrivs", rep.NoNewPrivs,
			"landlockABI", rep.LandlockABI, "capsDropped", rep.CapsDropped, "seccomp", rep.Seccomp)
	} else {
		log.Warn("sandbox disabled")
	}

	httpSrv := server.HTTPServer(&cfg, srv.Handler(), log)
	errc := make(chan error, 2)
	go func() { errc <- httpSrv.Serve(ln) }()
	var redirect *http.Server
	if redirectLn != nil {
		redirect = server.HTTPServer(&cfg, server.RedirectHandler(cfg.Port, cfg.TLS.ACMEWebroot), log)
		go func() { errc <- redirect.Serve(redirectLn) }()
	}
	scheme := "http"
	if cfg.TLS.Enabled {
		scheme = "https"
	}
	log.Info("battlechess listening", "version", version, "url", scheme+"://"+cfg.Addr()+"/", "data", dataDir)

	sig := make(chan os.Signal, 4)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
	for {
		select {
		case err := <-errc:
			if errors.Is(err, http.ErrServerClosed) {
				return nil
			}
			return err
		case s := <-sig:
			if s == syscall.SIGHUP {
				if certs != nil {
					if err := certs.Reload(); err != nil {
						log.Error("certificate reload failed, keeping the old one", "err", err)
					} else {
						log.Info("certificate reloaded")
					}
				}
				continue
			}
			log.Info("shutting down", "signal", s.String())
			srv.SetReady(false)
			ctx, cancel := context.WithTimeout(context.Background(), cfg.Timeouts.Shutdown.Duration)
			if redirect != nil {
				redirect.Shutdown(ctx)
			}
			err := httpSrv.Shutdown(ctx)
			cancel()
			return err
		}
	}
}

func newLogger(level, format string) *slog.Logger {
	var lv slog.Level
	_ = lv.UnmarshalText([]byte(level))
	opts := &slog.HandlerOptions{Level: lv}
	if format == "json" {
		return slog.New(slog.NewJSONHandler(os.Stderr, opts))
	}
	return slog.New(slog.NewTextHandler(os.Stderr, opts))
}
