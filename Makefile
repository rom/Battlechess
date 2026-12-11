# Battlechess build helpers.
VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
BIN     := bin/battlechess
GOFLAGS := -trimpath -buildvcs=false
LDFLAGS := -s -w -X main.version=$(VERSION)

# CGO must be off: the sandbox uses syscall.AllThreadsSyscall, which only
# exists in cgo-free binaries. The result is a fully static executable.
export CGO_ENABLED=0

.PHONY: all build test test-go test-js vet run certs install uninstall dist clean

all: build

build:
	go build $(GOFLAGS) -ldflags '$(LDFLAGS)' -o $(BIN) ./cmd/battlechess

test: vet test-go test-js

test-go:
	go test ./...

# rules engine and AI tests (Node 20+)
test-js:
	node --test web/test/*.test.mjs

vet:
	go vet ./...
	GOOS=darwin GOARCH=arm64 go vet ./...

# make run PORT=9000
PORT ?= 8080
run: build
	$(BIN) -config configs/battlechess.json -data-dir data -port $(PORT) -sandbox=false -log-level debug

certs:
	scripts/gen-selfsigned.sh -o tls/battlechess

install: build
	sudo scripts/install.sh -b $(BIN)

uninstall:
	sudo scripts/install.sh --uninstall

# static release binaries
dist:
	@mkdir -p dist
	for t in linux/amd64 linux/arm64 darwin/arm64 windows/amd64; do \
	  os=$${t%/*}; arch=$${t#*/}; ext=; [ $$os = windows ] && ext=.exe; \
	  GOOS=$$os GOARCH=$$arch go build $(GOFLAGS) -ldflags '$(LDFLAGS)' -o dist/battlechess-$$os-$$arch$$ext ./cmd/battlechess; \
	done

clean:
	go clean
	rm -f $(BIN) dist/battlechess-*
