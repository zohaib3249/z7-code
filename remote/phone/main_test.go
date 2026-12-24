package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// through asks the proxy for a connection and gives what it answered.
func through(t *testing.T, at, ask string) (net.Conn, *bufio.Reader, *http.Response) {
	t.Helper()
	c, err := net.Dial("tcp", at)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	_ = c.SetDeadline(time.Now().Add(5 * time.Second))
	fmt.Fprint(c, ask)
	in := bufio.NewReader(c)
	r, err := http.ReadResponse(in, &http.Request{Method: strings.Fields(ask)[0]})
	if err != nil {
		t.Fatal(err)
	}
	return c, in, r
}

func TestLeadsToOneComputerOnly(t *testing.T) {
	echo, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer echo.Close()
	go func() {
		for {
			c, err := echo.Accept()
			if err != nil {
				return
			}
			go func() {
				said, _ := io.ReadAll(c)
				_, _ = c.Write(append([]byte("heard "), said...))
				c.Close()
			}()
		}
	}()
	var called []string
	p := &proxy{call: func(_ context.Context, host string) (net.Conn, error) {
		called = append(called, host)
		if host == "asleep.a.ts.net" {
			return nil, errors.New("asleep")
		}
		return net.Dial("tcp", echo.Addr().String())
	}}
	p.lead("")
	s := httptest.NewUnstartedServer(nil)
	s.Config = serverFor(p)
	s.Start()
	defer s.Close()
	at := s.Listener.Addr().String()
	connect := func(to string) string { return "CONNECT " + to + " HTTP/1.1\r\nHost: " + to + "\r\n\r\n" }

	if _, _, r := through(t, at, connect("mac.a.ts.net:443")); r.StatusCode != 403 {
		t.Fatal("led somewhere before it was told where:", r.StatusCode)
	}
	p.lead("Mac.a.ts.net")
	for _, ask := range []string{connect("other.a.ts.net:443"), connect("mac.a.ts.net:22"), connect("127.0.0.1:443"), "GET http://mac.a.ts.net/ HTTP/1.1\r\nHost: mac.a.ts.net\r\n\r\n", "GET / HTTP/1.1\r\nHost: mac.a.ts.net:443\r\n\r\n"} {
		if _, _, r := through(t, at, ask); r.StatusCode != 403 {
			t.Errorf("%q got %d", ask, r.StatusCode)
		}
	}
	if len(called) > 0 {
		t.Fatal("called", called)
	}
	c, in, r := through(t, at, connect("mac.a.ts.net:443"))
	if r.StatusCode != 200 {
		t.Fatal(r.StatusCode)
	}
	fmt.Fprint(c, "hello")
	_ = c.(*net.TCPConn).CloseWrite()
	if said, _ := io.ReadAll(in); string(said) != "heard hello" {
		t.Fatalf("%q", said)
	}
	p.lead("asleep.a.ts.net")
	if _, _, r := through(t, at, connect("asleep.a.ts.net:443")); r.StatusCode != 502 {
		t.Fatal(r.StatusCode)
	}
}

func TestDoesNothingWithoutAFolder(t *testing.T) {
	var out strings.Builder
	if code := run(strings.NewReader("{}\n"), &out); code != 2 || out.String() != "" {
		t.Fatal(code, out.String())
	}
}
