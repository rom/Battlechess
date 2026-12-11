package scores

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func sub(name string, score int64) Submission {
	return Submission{Name: name, Score: score, Level: 5, Difficulty: "normal", XP: 100, Seconds: 600}
}

func TestCleanName(t *testing.T) {
	good := map[string]string{"  Ann  ": "Ann", "a  b": "a b", "Zoë_1.x": "Zoë_1.x"}
	for in, want := range good {
		got, err := CleanName(in)
		if err != nil || got != want {
			t.Errorf("CleanName(%q) = %q, %v", in, got, err)
		}
	}
	for _, bad := range []string{"", "   ", "<script>", "abcdefghijklmnopq"} {
		if _, err := CleanName(bad); !errors.Is(err, ErrInvalid) {
			t.Errorf("CleanName(%q) accepted", bad)
		}
	}
}

func TestValidate(t *testing.T) {
	s := sub("A", 1000)
	if err := s.Validate(); err != nil {
		t.Fatal(err)
	}
	bad := []Submission{
		{Name: "A", Score: 1, Level: 0, Difficulty: "normal"},
		{Name: "A", Score: 1, Level: 41, Difficulty: "normal"},
		{Name: "A", Score: 1, Level: 5, Difficulty: "x"},
		{Name: "A", Score: 1, Level: 5, Difficulty: "normal", Won: true},
		{Name: "A", Score: MaxScoreFor(4, "normal") + 10, Level: 5, Difficulty: "normal", Seconds: 600},
		{Name: "A", Score: 1, Level: 30, Difficulty: "normal", Seconds: 5},
	}
	for i, b := range bad {
		if err := b.Validate(); err == nil {
			t.Errorf("case %d accepted", i)
		}
	}
	won := Submission{Name: "W", Score: MaxScoreFor(40, "insane") - 1, Level: 40, Difficulty: "insane", Won: true, Seconds: 9000}
	if err := won.Validate(); err != nil {
		t.Errorf("max won run rejected: %v", err)
	}
}

func TestStoreRankingAndPersistence(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(dir, 3)
	if err != nil {
		t.Fatal(err)
	}
	for i, sc := range []int64{100, 500, 300, 50, 400} {
		if _, _, err := st.Add(sub(string(rune('A'+i)), sc)); err != nil {
			t.Fatal(err)
		}
	}
	top := st.Top("normal")
	if len(top) != 3 || top[0].Score != 500 || top[1].Score != 400 || top[2].Score != 300 {
		t.Fatalf("unexpected top: %+v", top)
	}
	rank, _, _ := st.Add(sub("Z", 10))
	if rank != 0 {
		t.Errorf("low score got rank %d, want 0 (not placed)", rank)
	}
	if len(st.Top("all")) != 3 {
		t.Errorf("all table: %+v", st.Top("all"))
	}
	st2, err := Open(dir, 3)
	if err != nil {
		t.Fatal(err)
	}
	if got := st2.Top("normal"); len(got) != 3 || got[0].Score != 500 {
		t.Fatalf("not persisted: %+v", got)
	}
}

func TestCorruptFileIsSetAside(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "scores.json"), []byte("{nope"), 0o600)
	st, err := Open(dir, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(st.Top("all")) != 0 {
		t.Fatal("expected empty store")
	}
}
