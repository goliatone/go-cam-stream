package data

import (
	"io/fs"
	"maps"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/goliatone/go-cam-stream/data/api"
)

func TestEmbeddedWeb(t *testing.T) {
	h, err := Web(http.NotFoundHandler())
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"/", "/index.html"} {
		r := httptest.NewRecorder()
		h.ServeHTTP(r, httptest.NewRequestWithContext(t.Context(), "GET", name, nil))
		if r.Code != 200 || !strings.Contains(r.Body.String(), "/assets/") || r.Header().Get("Cache-Control") != "no-store" {
			t.Fatal(name, r.Code)
		}
		// Grid tiles show the page's own frames as data: URLs.
		if policy := r.Header().Get("Content-Security-Policy"); !strings.Contains(policy, "img-src 'self' data:;") {
			t.Fatalf("%s policy does not allow data: images: %q", name, policy)
		}
	}
	for _, name := range []string{"/api/missing", "/api/cameras/missing", "/admin/missing", "/healthz/missing", "/readyz/missing", "/assets/missing.js", "/web/manifest.json", "/preview.html", "/cameras/unknown/missing"} {
		r := httptest.NewRecorder()
		h.ServeHTTP(r, httptest.NewRequestWithContext(t.Context(), "GET", name, nil))
		if r.Code != 404 {
			t.Fatal(name, r.Code)
		}
	}
	r := httptest.NewRecorder()
	h.ServeHTTP(r, httptest.NewRequestWithContext(t.Context(), "HEAD", "/", nil))
	if r.Code != 200 || r.Body.Len() != 0 || r.Header().Get("Content-Length") == "" {
		t.Fatal("HEAD")
	}
	r = httptest.NewRecorder()
	h.ServeHTTP(r, httptest.NewRequestWithContext(t.Context(), "POST", "/", nil))
	if r.Code != 405 {
		t.Fatal("unsafe asset request")
	}
}

func TestEmbeddedDashboardIcons(t *testing.T) {
	h, err := Web(http.NotFoundHandler())
	if err != nil {
		t.Fatal(err)
	}
	entry := httptest.NewRecorder()
	h.ServeHTTP(entry, httptest.NewRequestWithContext(t.Context(), "GET", "/", nil))
	for _, name := range []string{"app-icon", "favicon-idle", "favicon-live", "favicon-busy", "favicon-danger"} {
		files, err := fs.Glob(web, "web/assets/"+name+"-*.svg")
		if err != nil || len(files) != 1 {
			t.Fatalf("want one built %s SVG, got %v (%v)", name, files, err)
		}
		url := strings.TrimPrefix(files[0], "web")
		if name == "favicon-idle" && !strings.Contains(entry.Body.String(), `rel="icon" href="`+url+`"`) {
			t.Fatalf("dashboard entry does not link to %s before the app loads", url)
		}
		r := httptest.NewRecorder()
		h.ServeHTTP(r, httptest.NewRequestWithContext(t.Context(), "GET", url, nil))
		if r.Code != http.StatusOK || r.Header().Get("Content-Type") != "image/svg+xml" || !strings.HasPrefix(r.Body.String(), "<svg ") {
			t.Fatalf("%s did not serve as SVG: status %d, content type %q", url, r.Code, r.Header().Get("Content-Type"))
		}
	}
}

func TestMissingOrCorruptAssetsFailConstruction(t *testing.T) {
	root, err := fs.Sub(web, "web")
	if err != nil {
		t.Fatal(err)
	}
	routes, err := api.WebRoutes()
	if err != nil {
		t.Fatal(err)
	}
	original := fstest.MapFS{}
	if err = fs.WalkDir(root, ".", func(name string, e fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if e.IsDir() {
			return nil
		}
		b, err := fs.ReadFile(root, name)
		if err != nil {
			return err
		}
		original[name] = &fstest.MapFile{Data: b}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"index.html", "manifest.json"} {
		broken := fstest.MapFS{}
		maps.Copy(broken, original)
		delete(broken, name)
		if _, err = webHandler(broken, routes, http.NotFoundHandler()); err == nil {
			t.Fatal("accepted missing", name)
		}
	}
	for name := range original {
		if !strings.HasPrefix(name, "assets/") {
			continue
		}
		broken := fstest.MapFS{}
		maps.Copy(broken, original)
		delete(broken, name)
		if _, err = webHandler(broken, routes, http.NotFoundHandler()); err == nil {
			t.Fatal("accepted missing", name)
		}
		broken[name] = &fstest.MapFile{Data: []byte("changed")}
		if _, err = webHandler(broken, routes, http.NotFoundHandler()); err == nil {
			t.Fatal("accepted corruption", name)
		}
	}
}

func TestEmbeddedWebServesTheEntryAtAppRoutes(t *testing.T) {
	h, err := Web(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusTeapot)
	}))
	if err != nil {
		t.Fatal(err)
	}
	serve := func(method, target string) *httptest.ResponseRecorder {
		r := httptest.NewRecorder()
		h.ServeHTTP(r, httptest.NewRequestWithContext(t.Context(), method, target, nil))
		return r
	}
	entry := map[string]*httptest.ResponseRecorder{}
	for _, method := range []string{"GET", "HEAD", "POST", "DELETE"} {
		entry[method] = serve(method, "/")
	}
	if entry["GET"].Code != http.StatusOK || entry["HEAD"].Code != http.StatusOK || entry["HEAD"].Body.Len() != 0 ||
		entry["POST"].Code != http.StatusMethodNotAllowed || entry["POST"].Header().Get("Allow") != "GET, HEAD" {
		t.Fatalf("answers for /: GET %d, HEAD %d, POST %d", entry["GET"].Code, entry["HEAD"].Code, entry["POST"].Code)
	}
	// The same answer for every valid ID, so an address discloses nothing about
	// which cameras exist.
	longID := "A" + strings.Repeat("b", 127)
	for _, target := range []string{
		"/live", "/live?camera=front-door&stream=sub", "/live/wall",
		"/cameras",
		"/cameras/front-door", "/cameras/never-created", "/cameras/new", "/cameras/Garage_2", "/cameras/" + longID,
		"/cameras/front-door/connection", "/cameras/new/connection",
		"/cameras/front-door/pan-tilt", "/cameras/7/pan-tilt", "/cameras/front-door/patrol",
		"/add", "/add/details", "/add/check", "/add/done?camera=front-door",
	} {
		for method, want := range entry {
			got := serve(method, target)
			if got.Code != want.Code || got.Body.String() != want.Body.String() || !reflect.DeepEqual(got.Header(), want.Header()) {
				t.Errorf("%s %s = %d %v, want the answer for / (%d %v)", method, target, got.Code, got.Header(), want.Code, want.Header())
			}
		}
	}
	// Everything else is left to the next handler, as before the routes existed.
	for _, target := range []string{
		"/live/", "/live/wall/", "/live/wall/extra", "/LIVE", "/l%69ve", "/cameras/",
		"/cameras/a/b", "/cameras/a/connection/extra", "/cameras/front-door/settings",
		"/cameras/a%2Fb", "/cameras/a%2fb/connection", "/cameras/..", "/cameras/.", "/cameras/%2E%2E",
		"/cameras/-a", "/cameras/a%20b", "/cameras/" + longID + "c",
		"/api/cameras", "/api/cameras/front-door", "/s/abc", "/admin", "/assets/missing.js",
	} {
		if got := serve("GET", target); got.Code != http.StatusTeapot {
			t.Errorf("GET %s = %d, want the next handler", target, got.Code)
		}
	}
}

func TestInvalidWebRoutesFailConstruction(t *testing.T) {
	root, err := fs.Sub(web, "web")
	if err != nil {
		t.Fatal(err)
	}
	for _, routes := range [][]api.WebRoute{
		nil,
		{{Name: "live", Path: "/live/"}},
		{{Name: "api", Path: "/api/cameras"}},
		{{Name: "camera", Path: "/cameras/{camera_id}"}, {Name: "camera_new", Path: "/cameras/new"}},
	} {
		if _, err = webHandler(root, routes, http.NotFoundHandler()); err == nil {
			t.Errorf("accepted %v", routes)
		}
	}
}
