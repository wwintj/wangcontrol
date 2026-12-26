package updater

import (
	"strings"
	"testing"
)

func TestParseReleaseTagFromLocation(t *testing.T) {
	cases := []struct {
		loc  string
		want string
	}{
		{"https://github.com/wwintj/wangcontrol/releases/tag/v1.6.47", "v1.6.47"},
		{"/wwintj/wangcontrol/releases/tag/v2.0.1?foo=bar", "v2.0.1"},
		{"https://github.com/wwintj/wangcontrol/releases/tag/1.6.48#assets", "1.6.48"},
		{"https://github.com/wwintj/wangcontrol/releases", ""},
		{"", ""},
		{"https://github.com/wwintj/wangcontrol/releases/tag/latest", ""},
	}
	for _, tc := range cases {
		if got := parseReleaseTagFromLocation(tc.loc); got != tc.want {
			t.Fatalf("parseReleaseTagFromLocation(%q) = %q, want %q", tc.loc, got, tc.want)
		}
	}
}

func TestBuildPublicReleaseInfo(t *testing.T) {
	rel := buildPublicReleaseInfo("wwintj/wangcontrol", "v1.6.48")
	if rel.TagName != "v1.6.48" {
		t.Fatalf("TagName = %q, want v1.6.48", rel.TagName)
	}
	if rel.HTMLURL != "https://github.com/wwintj/wangcontrol/releases/tag/v1.6.48" {
		t.Fatalf("HTMLURL = %q", rel.HTMLURL)
	}
	wantAgent := ExpectedAssetName("agent")
	wantRelay := ExpectedAssetName("relay")
	seen := map[string]string{}
	for _, a := range rel.Assets {
		seen[a.Name] = a.BrowserDownloadURL
	}
	for _, want := range []string{wantAgent, wantRelay, "WangControl-Agent-Setup-windows-amd64.exe"} {
		u, ok := seen[want]
		if !ok || !strings.HasSuffix(u, "/releases/download/v1.6.48/"+want) {
			t.Fatalf("missing or invalid synthetic asset %q -> %q", want, u)
		}
	}
}
