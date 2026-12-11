package config

import (
	"flag"
	"os"
	"path/filepath"
	"testing"
)

func TestDefaultsValidate(t *testing.T) {
	c := Default()
	if err := c.Validate(); err != nil {
		t.Fatalf("defaults invalid: %v", err)
	}
}

func TestPrecedence(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "c.json")
	if err := os.WriteFile(file, []byte(`{"port":9000,"logLevel":"debug","game":{"lives":5}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg := Default()
	fs := flag.NewFlagSet("t", flag.ContinueOnError)
	f := Register(fs, &cfg)
	if err := fs.Parse([]string{"-port", "9100"}); err != nil {
		t.Fatal(err)
	}
	snap := f.Snapshot()
	cfg = Default()
	if err := Load(file, &cfg); err != nil {
		t.Fatal(err)
	}
	env := map[string]string{"BATTLECHESS_LIVES": "7", "BATTLECHESS_PORT": "9050"}
	if err := f.ApplyEnv(func(k string) (string, bool) { v, ok := env[k]; return v, ok }); err != nil {
		t.Fatal(err)
	}
	if err := f.ApplyFlags(snap); err != nil {
		t.Fatal(err)
	}
	if cfg.Port != 9100 {
		t.Errorf("port = %d, want flag value 9100", cfg.Port)
	}
	if cfg.Game.Lives != 7 {
		t.Errorf("lives = %d, want env value 7", cfg.Game.Lives)
	}
	if cfg.LogLevel != "debug" {
		t.Errorf("logLevel = %q, want file value", cfg.LogLevel)
	}
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestUnknownFieldRejected(t *testing.T) {
	file := filepath.Join(t.TempDir(), "c.json")
	os.WriteFile(file, []byte(`{"prot":1}`), 0o600)
	cfg := Default()
	if err := Load(file, &cfg); err == nil {
		t.Fatal("expected error for unknown field")
	}
}

func TestValidateRejects(t *testing.T) {
	cases := map[string]func(*Config){
		"port":       func(c *Config) { c.Port = 70000 },
		"difficulty": func(c *Config) { c.Game.DefaultDifficulty = "godlike" },
		"theme":      func(c *Config) { c.Game.Theme = "nope" },
		"tls":        func(c *Config) { c.TLS.Enabled = true },
		"volume":     func(c *Config) { c.Game.MusicVolume = 2 },
	}
	for name, mut := range cases {
		c := Default()
		mut(&c)
		if err := c.Validate(); err == nil {
			t.Errorf("%s: expected validation error", name)
		}
	}
}

func TestEnvName(t *testing.T) {
	if got := EnvName("tls-cert"); got != "BATTLECHESS_TLS_CERT" {
		t.Fatal(got)
	}
}
