// Package web embeds the browser client.
package web

import (
	"embed"
	"io/fs"
)

//go:embed index.html manifest.webmanifest favicon.svg css js
var files embed.FS

// FS returns the client files rooted at the web directory.
func FS() fs.FS { return files }
