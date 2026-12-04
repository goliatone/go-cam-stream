package api

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"sync"

	"github.com/goliatone/go-cam-stream/config"
)

// WebRouteCameraID is the only placeholder a web route path may hold. It
// stands for one path segment that config.ValidID accepts.
const WebRouteCameraID = "{camera_id}"

// The web app's addresses. The Go web handler serves the app shell for exactly
// these shapes, and the frontend router imports the same file, so neither can
// add an address the other does not know.
//
//go:embed web_routes.json
var webRoutesJSON []byte

// WebRoute is one address of the web app: the name the frontend router uses
// and a path of literal segments with at most one WebRouteCameraID segment.
type WebRoute struct {
	Name string `json:"name"`
	Path string `json:"path"`
}

// First path segments that other handlers own: the API, go-admin, the built
// assets, the share and conversation pages with their APIs and assets, and the
// probes. An app route never starts with one, so the shell cannot shadow them.
var reservedWebRouteSegments = map[string]bool{
	"admin": true, "api": true, "assets": true,
	"conversation-api": true, "conversation-assets": true, "r": true,
	"s": true, "share-api": true, "share-assets": true,
	"healthz": true, "readyz": true,
}

var (
	webRouteName    = regexp.MustCompile(`^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$`)
	webRouteSegment = regexp.MustCompile(`^[a-z0-9]+(?:-[a-z0-9]+)*$`)
)

// WebRoutes decodes the embedded route table. Check it with ValidateWebRoutes
// before serving it.
func WebRoutes() ([]WebRoute, error) {
	var table struct {
		Routes []WebRoute `json:"routes"`
	}
	decoder := json.NewDecoder(bytes.NewReader(webRoutesJSON))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&table); err != nil {
		return nil, fmt.Errorf("web route table: %w", err)
	}
	if decoder.More() {
		return nil, errors.New("web route table: trailing data")
	}
	return table.Routes, nil
}

// ValidateWebRoutes checks the table's rules. Names are unique snake_case
// words. A path starts with a slash and has one or more segments, each a
// lowercase kebab-case literal or WebRouteCameraID. The first segment is a
// literal that no other handler owns, at most one segment is
// WebRouteCameraID, and no path ends in a slash. No address matches two
// routes, so a camera ID can never be read as a literal and the reverse.
func ValidateWebRoutes(routes []WebRoute) error {
	if len(routes) == 0 {
		return errors.New("web route table: no routes")
	}
	names := make(map[string]bool, len(routes))
	shapes := make([][]string, 0, len(routes))
	for _, route := range routes {
		if !webRouteName.MatchString(route.Name) {
			return fmt.Errorf("web route %q: invalid name", route.Name)
		}
		if names[route.Name] {
			return fmt.Errorf("web route %q: duplicate name", route.Name)
		}
		names[route.Name] = true
		segments, err := webRouteSegments(route.Path)
		if err != nil {
			return fmt.Errorf("web route %q: %w", route.Name, err)
		}
		for i, other := range shapes {
			if webRouteShapesOverlap(segments, other) {
				return fmt.Errorf("web route %q: path %q matches the same addresses as %q", route.Name, route.Path, routes[i].Path)
			}
		}
		shapes = append(shapes, segments)
	}
	return nil
}

func webRouteSegments(path string) ([]string, error) {
	if !strings.HasPrefix(path, "/") || path == "/" {
		return nil, fmt.Errorf("path %q must start with a slash and name a segment", path)
	}
	segments := strings.Split(path[1:], "/")
	cameraIDs := 0
	for i, segment := range segments {
		switch {
		case segment == WebRouteCameraID && i > 0:
			cameraIDs++
		case segment == WebRouteCameraID:
			return nil, fmt.Errorf("path %q must start with a literal segment", path)
		case !webRouteSegment.MatchString(segment):
			return nil, fmt.Errorf("path %q has an invalid segment %q", path, segment)
		case i == 0 && reservedWebRouteSegments[segment]:
			return nil, fmt.Errorf("path %q starts with the reserved segment %q", path, segment)
		}
	}
	if cameraIDs > 1 {
		return nil, fmt.Errorf("path %q has more than one %s", path, WebRouteCameraID)
	}
	return segments, nil
}

// AppRoute reports whether an escaped request path, r.URL.EscapedPath(), is
// one of the embedded table's addresses. A WebRouteCameraID segment matches
// any value config.ValidID accepts, so an encoded slash or percent sign never
// matches, and the answer never depends on which cameras exist. Every path is
// refused when the embedded table is invalid; data.Web refuses to start then.
func AppRoute(escapedPath string) bool { return embeddedAppRoutes()(escapedPath) }

var embeddedAppRoutes = sync.OnceValue(func() func(string) bool {
	routes, err := WebRoutes()
	if err != nil {
		return func(string) bool { return false }
	}
	match, err := AppRouteMatcher(routes)
	if err != nil {
		return func(string) bool { return false }
	}
	return match
})

// AppRouteMatcher checks routes with ValidateWebRoutes and returns AppRoute's
// matcher for them.
func AppRouteMatcher(routes []WebRoute) (func(escapedPath string) bool, error) {
	if err := ValidateWebRoutes(routes); err != nil {
		return nil, err
	}
	shapes := make([][]string, len(routes))
	for i, route := range routes {
		shapes[i] = strings.Split(route.Path[1:], "/")
	}
	return func(escapedPath string) bool {
		if !strings.HasPrefix(escapedPath, "/") {
			return false
		}
		segments := strings.Split(escapedPath[1:], "/")
		for _, shape := range shapes {
			if webRouteMatches(shape, segments) {
				return true
			}
		}
		return false
	}, nil
}

func webRouteMatches(shape, segments []string) bool {
	if len(shape) != len(segments) {
		return false
	}
	for i, segment := range shape {
		if segment == WebRouteCameraID {
			if !config.ValidID(segments[i]) {
				return false
			}
		} else if segment != segments[i] {
			return false
		}
	}
	return true
}

// Every literal segment is also a valid camera ID, so a literal and a
// placeholder in the same position match the same address.
func webRouteShapesOverlap(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] && a[i] != WebRouteCameraID && b[i] != WebRouteCameraID {
			return false
		}
	}
	return true
}
