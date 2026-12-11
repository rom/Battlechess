// Package server is the Battlechess HTTP server: the embedded web client,
// the top-10 API, health checks, TLS and security headers.
package server

import (
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/rom/battlechess/internal/config"
	"github.com/rom/battlechess/internal/scores"
)

// Version is set by main (from -ldflags).
var Version = "dev"

// Server bundles the handlers.
type Server struct {
	cfg     *config.Config
	log     *slog.Logger
	static  *staticFiles
	scores  *scores.Store
	limiter *rateLimiter
	trusted []netip.Prefix
	csp     string
	ready   atomic.Bool
	started time.Time
}

// New prepares a server. web is the embedded client file system.
func New(cfg *config.Config, web fs.FS, store *scores.Store, log *slog.Logger) (*Server, error) {
	st, err := loadStatic(web)
	if err != nil {
		return nil, fmt.Errorf("loading web client: %w", err)
	}
	if _, ok := st.files["/index.html"]; !ok {
		return nil, errors.New("web client has no index.html")
	}
	s := &Server{cfg: cfg, log: log, static: st, scores: store, started: time.Now(),
		limiter: newRateLimiter(cfg.Scores.SubmitPerMinute, time.Minute)}
	for _, p := range cfg.TrustedProxies {
		pr, err := config.ParsePrefix(p)
		if err != nil {
			return nil, err
		}
		s.trusted = append(s.trusted, pr.Masked())
	}
	s.csp = strings.Join([]string{
		"default-src 'self'",
		"script-src 'self'",
		"style-src 'self'",
		"img-src 'self' data: blob:",
		"font-src 'self'",
		"media-src 'self' blob:",
		"connect-src 'self'",
		"worker-src 'self'",
		"manifest-src 'self'",
		"object-src 'none'",
		"base-uri 'none'",
		"form-action 'self'",
		"frame-ancestors " + strings.Join(cfg.FrameAncestors, " "),
	}, "; ")
	s.ready.Store(true)
	return s, nil
}

// SetReady toggles /readyz (false while shutting down).
func (s *Server) SetReady(v bool) { s.ready.Store(v) }

// Handler returns the complete HTTP handler.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		io.WriteString(w, "ok\n")
	})
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		if !s.ready.Load() {
			http.Error(w, "shutting down", http.StatusServiceUnavailable)
			return
		}
		io.WriteString(w, "ready\n")
	})
	mux.HandleFunc("GET /api/config", s.handleClientConfig)
	mux.HandleFunc("GET /api/version", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"name": "battlechess", "version": Version})
	})
	mux.HandleFunc("GET /api/scores", s.handleScores)
	mux.HandleFunc("POST /api/scores", s.handleSubmit)
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		s.static.ServeHTTP(w, r)
	})
	return s.secure(s.logRequests(mux))
}

// secure adds the security headers to every response.
func (s *Server) secure(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", s.csp)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "same-origin")
		h.Set("Cross-Origin-Resource-Policy", "same-origin")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), interest-cohort=()")
		h.Set("X-Permitted-Cross-Domain-Policies", "none")
		if len(s.cfg.FrameAncestors) == 1 && s.cfg.FrameAncestors[0] == "'none'" {
			h.Set("X-Frame-Options", "DENY")
		}
		if s.cfg.TLS.Enabled && s.cfg.TLS.HSTSMaxAge > 0 {
			h.Set("Strict-Transport-Security", "max-age="+strconv.Itoa(s.cfg.TLS.HSTSMaxAge))
		}
		if len(r.URL.Path) > 2048 || strings.Contains(r.URL.Path, "\x00") {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		next.ServeHTTP(w, r)
	})
}

type statusWriter struct {
	http.ResponseWriter
	status int
	n      int
}

func (w *statusWriter) WriteHeader(c int) { w.status = c; w.ResponseWriter.WriteHeader(c) }
func (w *statusWriter) Write(b []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	n, err := w.ResponseWriter.Write(b)
	w.n += n
	return n, err
}

func (s *Server) logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		sw := &statusWriter{ResponseWriter: w}
		next.ServeHTTP(sw, r)
		lvl := slog.LevelDebug
		if sw.status >= 500 {
			lvl = slog.LevelWarn
		}
		s.log.Log(r.Context(), lvl, "http", "method", r.Method, "path", r.URL.Path, "status", sw.status,
			"bytes", sw.n, "dur", time.Since(start).Round(time.Microsecond), "client", s.clientIP(r).String())
	})
}

// clientIP returns the peer address, or the forwarded client when the peer
// is a trusted proxy (the right-most untrusted X-Forwarded-For entry).
func (s *Server) clientIP(r *http.Request) netip.Addr {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	peer, err := netip.ParseAddr(host)
	if err != nil {
		return netip.Addr{}
	}
	peer = peer.Unmap()
	if !s.cfg.TrustProxyHeaders && !s.isTrusted(peer) {
		return peer
	}
	xff := r.Header.Values("X-Forwarded-For")
	var hops []string
	for _, v := range xff {
		for _, p := range strings.Split(v, ",") {
			if p = strings.TrimSpace(p); p != "" {
				hops = append(hops, p)
			}
		}
	}
	for i := len(hops) - 1; i >= 0; i-- {
		a, err := netip.ParseAddr(hops[i])
		if err != nil {
			break
		}
		a = a.Unmap()
		if s.cfg.TrustProxyHeaders || !s.isTrusted(a) {
			return a
		}
	}
	return peer
}

func (s *Server) isTrusted(a netip.Addr) bool {
	for _, p := range s.trusted {
		if p.Contains(a) {
			return true
		}
	}
	return false
}

// handleClientConfig gives the browser the server's gameplay defaults.
func (s *Server) handleClientConfig(w http.ResponseWriter, r *http.Request) {
	g := s.cfg.Game
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{
		"version":           Version,
		"defaultDifficulty": g.DefaultDifficulty,
		"difficulties":      config.Difficulties,
		"themes":            config.Themes,
		"lives":             g.Lives,
		"theme":             g.Theme,
		"musicVolume":       g.MusicVolume,
		"sfxVolume":         g.SfxVolume,
		"tideTurns":         g.TideTurns,
		"fightTimeLimit":    g.FightTimeLimit,
		"unlockAll":         g.UnlockAll,
		"exitUrl":           g.ExitURL,
		"scores":            s.cfg.Scores.Enabled,
		"maxEntries":        s.cfg.Scores.MaxEntries,
	})
}

func (s *Server) handleScores(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !s.cfg.Scores.Enabled {
		writeJSON(w, http.StatusOK, map[string]any{"enabled": false, "entries": []any{}})
		return
	}
	d := r.URL.Query().Get("difficulty")
	if !scores.KnownDifficulty(d) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unknown difficulty"})
		return
	}
	if d == "" {
		d = "all"
	}
	resp := map[string]any{"enabled": true, "difficulty": d, "entries": s.scores.Top(d)}
	if r.URL.Query().Get("tables") == "1" {
		resp["tables"] = s.scores.Tables()
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleSubmit(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !s.cfg.Scores.Enabled {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "scores are disabled"})
		return
	}
	if ct := r.Header.Get("Content-Type"); !strings.HasPrefix(strings.ToLower(ct), "application/json") {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "expected application/json"})
		return
	}
	// Browsers always send Origin on POST: reject cross-site submissions.
	if o := r.Header.Get("Origin"); o != "" && !sameOrigin(o, r) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "cross-origin request"})
		return
	}
	if sfs := r.Header.Get("Sec-Fetch-Site"); sfs != "" && sfs != "same-origin" && sfs != "none" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "cross-site request"})
		return
	}
	ip := s.clientIP(r)
	if !s.limiter.allow(ip.String()) {
		w.Header().Set("Retry-After", "60")
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "too many submissions, try again in a minute"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, s.cfg.MaxBodyBytes)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	var sub scores.Submission
	if err := dec.Decode(&sub); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "malformed JSON"})
		return
	}
	rank, e, err := s.scores.Add(sub)
	switch {
	case errors.Is(err, scores.ErrInvalid):
		s.log.Info("score rejected", "client", ip.String(), "err", err)
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	case err != nil:
		s.log.Error("saving score", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not save the score"})
		return
	}
	s.log.Info("score", "name", e.Name, "score", e.Score, "level", e.Level, "difficulty", e.Difficulty, "rank", rank)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "rank": rank, "entry": e, "entries": s.scores.Top(e.Difficulty)})
}

func sameOrigin(origin string, r *http.Request) bool {
	o := strings.TrimPrefix(strings.TrimPrefix(origin, "https://"), "http://")
	return strings.EqualFold(o, r.Host)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(true)
	enc.Encode(v)
}

func itoa(n int) string { return strconv.Itoa(n) }

// ---------------------------------------------------------------------------
// HTTP servers

// TLSConfig returns hardened TLS settings using the reloader.
func TLSConfig(minVersion string, cr *CertReloader) *tls.Config {
	v := uint16(tls.VersionTLS12)
	if minVersion == "1.3" {
		v = tls.VersionTLS13
	}
	return &tls.Config{
		MinVersion:     v,
		GetCertificate: cr.GetCertificate,
		NextProtos:     []string{"h2", "http/1.1"},
		CipherSuites: []uint16{ // TLS 1.2 only; 1.3 suites are not configurable
			tls.TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256, tls.TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256,
			tls.TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384, tls.TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384,
			tls.TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256, tls.TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256,
		},
	}
}

// HTTPServer wraps h with the configured timeouts.
func HTTPServer(cfg *config.Config, h http.Handler, log *slog.Logger) *http.Server {
	return &http.Server{
		Handler:           h,
		ReadHeaderTimeout: cfg.Timeouts.ReadHeader.Duration,
		ReadTimeout:       cfg.Timeouts.Read.Duration,
		WriteTimeout:      cfg.Timeouts.Write.Duration,
		IdleTimeout:       cfg.Timeouts.Idle.Duration,
		MaxHeaderBytes:    32 << 10,
		ErrorLog:          slog.NewLogLogger(log.Handler(), slog.LevelWarn),
	}
}

// RedirectHandler sends plain HTTP to HTTPS on httpsPort and serves ACME
// http-01 challenges from webroot.
func RedirectHandler(httpsPort int, webroot string) http.Handler {
	mux := http.NewServeMux()
	if webroot != "" {
		fsrv := http.StripPrefix("/.well-known/acme-challenge/", http.FileServer(noDirFS{http.Dir(webroot + "/.well-known/acme-challenge")}))
		mux.Handle("/.well-known/acme-challenge/", fsrv)
	}
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		host := r.Host
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		if host == "" || strings.ContainsAny(host, "/\\@ ") {
			http.Error(w, "bad host", http.StatusBadRequest)
			return
		}
		if strings.Contains(host, ":") {
			host = "[" + host + "]"
		}
		target := "https://" + host
		if httpsPort != 443 {
			target += ":" + strconv.Itoa(httpsPort)
		}
		target += r.URL.RequestURI()
		w.Header().Set("Connection", "close")
		http.Redirect(w, r, target, http.StatusMovedPermanently)
	})
	return mux
}

// noDirFS hides directory listings.
type noDirFS struct{ fs http.FileSystem }

func (n noDirFS) Open(name string) (http.File, error) {
	f, err := n.fs.Open(name)
	if err != nil {
		return nil, err
	}
	if st, err := f.Stat(); err == nil && st.IsDir() {
		f.Close()
		return nil, fs.ErrNotExist
	}
	return f, nil
}
