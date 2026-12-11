// Package scores keeps the Battlechess top-10 lists, one per difficulty, in
// a JSON file that is replaced atomically on every change.
package scores

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

// MaxLevel is the last level of the campaign.
const MaxLevel = 40

// Difficulty multipliers; they must match web/js/levels.js (DIFFICULTIES).
var multipliers = map[string]float64{
	"super-easy": 0.5, "easy": 0.75, "normal": 1, "hard": 1.5, "super-hard": 2, "insane": 3,
}

// Entry is one top-list line.
type Entry struct {
	Name       string    `json:"name"`
	Score      int64     `json:"score"`
	Level      int       `json:"level"`
	Difficulty string    `json:"difficulty"`
	Won        bool      `json:"won"`
	XP         int       `json:"xp"`
	Seconds    int       `json:"seconds"`
	Date       time.Time `json:"date"`
}

// Submission is what the client posts at the end of a campaign run.
type Submission struct {
	Name       string `json:"name"`
	Score      int64  `json:"score"`
	Level      int    `json:"level"`
	Difficulty string `json:"difficulty"`
	Won        bool   `json:"won"`
	XP         int    `json:"xp"`
	Seconds    int    `json:"seconds"`
}

// ErrInvalid wraps validation errors (HTTP 400).
var ErrInvalid = errors.New("invalid submission")

// MaxScoreFor is the highest score a run that reached the given level can
// have. Per cleared level the client awards at most 6000 + 1500*level
// points before the difficulty multiplier (see web/js/game.js, scoring).
func MaxScoreFor(level int, difficulty string) int64 {
	m, ok := multipliers[difficulty]
	if !ok {
		return 0
	}
	var sum float64
	for l := 1; l <= level && l <= MaxLevel; l++ {
		sum += 6000 + 1500*float64(l)
	}
	return int64(sum*m) + 1
}

// CleanName normalises a player name: letters, digits, spaces, - _ . only,
// 1-16 characters, whitespace collapsed.
func CleanName(s string) (string, error) {
	var b strings.Builder
	space := false
	for _, r := range strings.TrimSpace(s) {
		switch {
		case unicode.IsLetter(r) || unicode.IsDigit(r) || r == '-' || r == '_' || r == '.':
			b.WriteRune(r)
			space = false
		case unicode.IsSpace(r):
			if !space {
				b.WriteRune(' ')
				space = true
			}
		default:
			return "", fmt.Errorf("%w: name may only contain letters, digits, spaces, - _ .", ErrInvalid)
		}
	}
	name := strings.TrimSpace(b.String())
	if n := utf8.RuneCountInString(name); n < 1 || n > 16 {
		return "", fmt.Errorf("%w: name must be 1-16 characters", ErrInvalid)
	}
	return name, nil
}

// Validate checks a submission for plausibility.
func (s *Submission) Validate() error {
	name, err := CleanName(s.Name)
	if err != nil {
		return err
	}
	s.Name = name
	if _, ok := multipliers[s.Difficulty]; !ok {
		return fmt.Errorf("%w: unknown difficulty", ErrInvalid)
	}
	if s.Level < 1 || s.Level > MaxLevel {
		return fmt.Errorf("%w: level out of range", ErrInvalid)
	}
	if s.Won && s.Level != MaxLevel {
		return fmt.Errorf("%w: a won run ends at level %d", ErrInvalid, MaxLevel)
	}
	cleared := s.Level - 1
	if s.Won {
		cleared = s.Level
	}
	if s.Score < 0 || s.Score > MaxScoreFor(max(cleared, 1), s.Difficulty) {
		return fmt.Errorf("%w: implausible score", ErrInvalid)
	}
	if s.XP < 0 || s.XP > 1_000_000 {
		return fmt.Errorf("%w: implausible xp", ErrInvalid)
	}
	// Every cleared level takes a few moves and at least one fight.
	if s.Seconds < 0 || s.Seconds > 30*24*3600 || s.Seconds < cleared*10 {
		return fmt.Errorf("%w: implausible duration", ErrInvalid)
	}
	return nil
}

type fileFormat struct {
	Version int                `json:"version"`
	Tables  map[string][]Entry `json:"tables"`
}

// Store is a concurrency-safe set of top lists.
type Store struct {
	mu     sync.RWMutex
	path   string
	max    int
	tables map[string][]Entry
	now    func() time.Time
}

// Open loads (or creates) the store in dir.
func Open(dir string, maxEntries int) (*Store, error) {
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return nil, err
	}
	s := &Store{path: filepath.Join(dir, "scores.json"), max: maxEntries, tables: map[string][]Entry{}, now: time.Now}
	b, err := os.ReadFile(s.path)
	switch {
	case errors.Is(err, os.ErrNotExist):
		return s, nil
	case err != nil:
		return nil, err
	}
	var f fileFormat
	if err := json.Unmarshal(b, &f); err != nil {
		// Keep the broken file for inspection and start empty.
		_ = os.Rename(s.path, s.path+".corrupt-"+time.Now().Format("20060102-150405"))
		return s, nil
	}
	for d, list := range f.Tables {
		if _, ok := multipliers[d]; ok {
			s.tables[d] = trim(list, maxEntries)
		}
	}
	return s, nil
}

func trim(list []Entry, n int) []Entry {
	sort.SliceStable(list, func(i, j int) bool { return better(list[i], list[j]) })
	if len(list) > n {
		list = list[:n]
	}
	return list
}

func better(a, b Entry) bool {
	if a.Score != b.Score {
		return a.Score > b.Score
	}
	if a.Level != b.Level {
		return a.Level > b.Level
	}
	return a.Date.Before(b.Date)
}

// Add stores a validated submission and returns its 1-based rank in its
// difficulty table (0 = did not make the list).
func (s *Store) Add(sub Submission) (int, Entry, error) {
	if err := sub.Validate(); err != nil {
		return 0, Entry{}, err
	}
	e := Entry{Name: sub.Name, Score: sub.Score, Level: sub.Level, Difficulty: sub.Difficulty,
		Won: sub.Won, XP: sub.XP, Seconds: sub.Seconds, Date: s.now().UTC().Truncate(time.Second)}
	s.mu.Lock()
	defer s.mu.Unlock()
	list := trim(append(append([]Entry(nil), s.tables[sub.Difficulty]...), e), s.max)
	rank := 0
	for i, x := range list {
		if x == e {
			rank = i + 1
			break
		}
	}
	if rank == 0 {
		return 0, e, nil
	}
	old := s.tables[sub.Difficulty]
	s.tables[sub.Difficulty] = list
	if err := s.saveLocked(); err != nil {
		s.tables[sub.Difficulty] = old
		return 0, e, err
	}
	return rank, e, nil
}

// Top returns the best entries of one difficulty, or of all of them merged
// when difficulty is "all" or "".
func (s *Store) Top(difficulty string) []Entry {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var out []Entry
	if difficulty == "" || difficulty == "all" {
		for _, l := range s.tables {
			out = append(out, l...)
		}
	} else {
		out = append(out, s.tables[difficulty]...)
	}
	out = trim(out, s.max)
	if out == nil {
		out = []Entry{}
	}
	return out
}

// Tables returns a copy of all tables (every difficulty present).
func (s *Store) Tables() map[string][]Entry {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := map[string][]Entry{}
	for d := range multipliers {
		out[d] = append([]Entry{}, s.tables[d]...)
	}
	return out
}

// KnownDifficulty reports whether d names a difficulty (or "all").
func KnownDifficulty(d string) bool {
	_, ok := multipliers[d]
	return ok || d == "all" || d == ""
}

func (s *Store) saveLocked() error {
	b, err := json.MarshalIndent(fileFormat{Version: 1, Tables: s.tables}, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(s.path), ".scores-*.json")
	if err != nil {
		return err
	}
	if _, err := tmp.Write(b); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	if err := os.Chmod(tmp.Name(), 0o640); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	return os.Rename(tmp.Name(), s.path)
}
