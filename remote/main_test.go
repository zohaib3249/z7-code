package main

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func TestPassesOnlyTheUsersDevicesAndProvesItself(t *testing.T) {
	var got http.Header
	var host string
	listener := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got, host = r.Header, r.Host
		_, _ = io.WriteString(w, "page")
	}))
	defer listener.Close()
	to, _ := url.Parse(listener.URL)
	mine := true
	who := func(context.Context, string) (string, error) {
		if !mine {
			return "", errors.New("no")
		}
		return "Anna's phone", nil
	}
	ask := func() *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "https://z7-code.example.ts.net/x", nil)
		r.Header.Set(helperHeader, "made up")
		r.Header.Set(deviceHeader, "made up")
		w := httptest.NewRecorder()
		serverFor(who, to, "the secret").Handler.ServeHTTP(w, r)
		return w
	}
	if w := ask(); w.Code != 200 || w.Body.String() != "page" {
		t.Fatal(w.Code, w.Body)
	}
	if v := got.Values(helperHeader); len(v) != 1 || v[0] != "the secret" {
		t.Fatal(v)
	}
	if v := got.Values(deviceHeader); len(v) != 1 || v[0] != "Anna%27s+phone" {
		t.Fatal(v)
	}
	if host != "z7-code.example.ts.net" {
		t.Fatal(host)
	}
	mine, got = false, nil
	if w := ask(); w.Code != 403 || got != nil {
		t.Fatal(w.Code, got)
	}
}
