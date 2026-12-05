package api_test

import (
	"testing"

	"github.com/goliatone/go-cam-stream/data/api"
)

func TestEmbeddedWebRoutesHoldTheShellAddresses(t *testing.T) {
	routes, err := api.WebRoutes()
	if err != nil {
		t.Fatal(err)
	}
	if err = api.ValidateWebRoutes(routes); err != nil {
		t.Fatal(err)
	}
	paths := map[string]string{}
	for _, route := range routes {
		paths[route.Name] = route.Path
	}
	for name, path := range map[string]string{
		"live":              "/live",
		"wall":              "/live/wall",
		"cameras":           "/cameras",
		"camera":            "/cameras/{camera_id}",
		"camera_connection": "/cameras/{camera_id}/connection",
		"camera_pan_tilt":   "/cameras/{camera_id}/pan-tilt",
		"camera_patrol":     "/cameras/{camera_id}/patrol",
	} {
		if paths[name] != path {
			t.Errorf("route %q = %q, want %q", name, paths[name], path)
		}
	}
}

func TestAppRouteMatchesShapesWithValidCameraIDs(t *testing.T) {
	for path, want := range map[string]bool{
		"/live": true, "/live/wall": true, "/cameras": true,
		"/cameras/front-door": true, "/cameras/new": true, "/cameras/Garage_2/connection": true, "/cameras/7/pan-tilt": true, "/cameras/7/patrol": true,
		"": false, "/": false, "live": false, "/live/": false, "/live/wall/": false, "/LIVE": false,
		"/cameras/": false, "/cameras/a/b": false, "/cameras/a/connection/x": false,
		"/cameras/a%2Fb": false, "/cameras/..": false, "/cameras/%2E%2E": false, "/cameras/-a": false,
		"/api/cameras": false, "/s/abc": false, "/assets/index.js": false,
	} {
		if got := api.AppRoute(path); got != want {
			t.Errorf("AppRoute(%q) = %v, want %v", path, got, want)
		}
	}
}

func TestValidateWebRoutesAcceptsLaterPhaseShapes(t *testing.T) {
	routes := []api.WebRoute{
		{Name: "live", Path: "/live"},
		{Name: "camera", Path: "/cameras/{camera_id}"},
		{Name: "camera_patrol", Path: "/cameras/{camera_id}/patrol"},
		{Name: "add", Path: "/add"},
		{Name: "add_check", Path: "/add/check"},
		{Name: "add2", Path: "/add-2/step-3"},
	}
	if err := api.ValidateWebRoutes(routes); err != nil {
		t.Fatal(err)
	}
}

func TestValidateWebRoutesRejectsUnsafeTables(t *testing.T) {
	live := api.WebRoute{Name: "live", Path: "/live"}
	for name, routes := range map[string][]api.WebRoute{
		"empty table":             nil,
		"empty name":              {{Name: "", Path: "/live"}},
		"uppercase name":          {{Name: "Live", Path: "/live"}},
		"hyphenated name":         {{Name: "pan-tilt", Path: "/pan-tilt"}},
		"duplicate name":          {live, {Name: "live", Path: "/other"}},
		"duplicate path":          {live, {Name: "again", Path: "/live"}},
		"relative path":           {{Name: "live", Path: "live"}},
		"root path":               {{Name: "root", Path: "/"}},
		"empty path":              {{Name: "none", Path: ""}},
		"trailing slash":          {{Name: "live", Path: "/live/"}},
		"empty segment":           {{Name: "wall", Path: "/live//wall"}},
		"uppercase segment":       {{Name: "live", Path: "/Live"}},
		"underscore segment":      {{Name: "pan_tilt", Path: "/pan_tilt"}},
		"dotted segment":          {{Name: "index", Path: "/index.html"}},
		"dot dot segment":         {{Name: "up", Path: "/live/.."}},
		"encoded slash":           {{Name: "live", Path: "/live%2Fwall"}},
		"query":                   {{Name: "live", Path: "/live?camera=a"}},
		"other placeholder":       {{Name: "camera", Path: "/cameras/{id}"}},
		"leading camera ID":       {{Name: "camera", Path: "/{camera_id}"}},
		"two camera IDs":          {{Name: "pair", Path: "/cameras/{camera_id}/{camera_id}"}},
		"camera ID beside a word": {{Name: "camera", Path: "/cameras/{camera_id}"}, {Name: "camera_new", Path: "/cameras/new"}},
		"word beside a camera ID": {{Name: "camera_new", Path: "/cameras/new"}, {Name: "camera", Path: "/cameras/{camera_id}"}},
		"api prefix":              {{Name: "api", Path: "/api/live"}},
		"admin prefix":            {{Name: "admin", Path: "/admin"}},
		"assets prefix":           {{Name: "assets", Path: "/assets/live"}},
		"share page":              {{Name: "share", Path: "/s/{camera_id}"}},
		"share API":               {{Name: "share_api", Path: "/share-api"}},
		"share assets":            {{Name: "share_assets", Path: "/share-assets"}},
		"conversation page":       {{Name: "room", Path: "/r/{camera_id}"}},
		"conversation API":        {{Name: "conversation_api", Path: "/conversation-api"}},
		"conversation assets":     {{Name: "conversation_assets", Path: "/conversation-assets"}},
		"health probe":            {{Name: "healthz", Path: "/healthz"}},
		"ready probe":             {{Name: "readyz", Path: "/readyz"}},
	} {
		if err := api.ValidateWebRoutes(routes); err == nil {
			t.Errorf("%s: accepted %v", name, routes)
		}
	}
}
