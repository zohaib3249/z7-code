// The part of the Android app that brings it into the user's private network, so the phone needs no other app for it.
// Started by the app (android/, Helper.java), never by hand. Built without cgo, so no Android NDK is needed.
//
// It is a proxy on 127.0.0.1 for the page in the app. It leads to one place only: the HTTPS port of the one computer
// the phone is connected to. The page speaks HTTPS with that computer itself, so nothing can be read here.
//
// Orders come on the standard input, a line of JSON each; when it closes, this ends. How it is goes to the standard
// output, a line of JSON each time it changes; the first line is the port.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"time"

	"z7/remote/network"
)

type order struct {
	// The first one.
	Dir  string `json:"dir"`
	Name string `json:"name"`
	// The computer to lead to.
	Host string `json:"host"`
	// "moved": the phone is in another network. "leave": sign out and end.
	Do string `json:"do"`
}

func main() {
	log.SetOutput(io.Discard)
	os.Exit(run(os.Stdin, os.Stdout))
}

func run(orders io.Reader, answers io.Writer) int {
	in := bufio.NewScanner(orders)
	var s order
	if !in.Scan() || json.Unmarshal(in.Bytes(), &s) != nil || s.Dir == "" {
		return 2
	}
	out := json.NewEncoder(answers)
	way, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		_ = out.Encode(network.State{Is: "problem", Text: "listen"})
		return 1
	}
	defer way.Close()
	_ = out.Encode(map[string]int{"port": way.Addr().(*net.TCPAddr).Port})
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	n, err := network.Join(s.Dir, s.Name, func(state network.State) { _ = out.Encode(state) })
	if err != nil {
		_ = out.Encode(network.State{Is: "problem", Text: "start"})
		return 1
	}
	defer n.Close()
	p := &proxy{call: n.Call}
	p.lead(s.Host)
	go func() { _ = serverFor(p).Serve(way) }()
	go n.Watch(ctx)
	for in.Scan() {
		var o order
		if json.Unmarshal(in.Bytes(), &o) != nil {
			continue
		}
		switch {
		case o.Do == "moved":
			n.Moved()
		case o.Do == "leave":
			bye, end := context.WithTimeout(ctx, 10*time.Second)
			_ = n.Leave(bye)
			end()
			return 0
		case o.Host != "":
			p.lead(o.Host)
		}
	}
	return 0
}

// proxy passes connections on, to one computer only. Other apps on the phone can find its port, as they can use the
// connection of Tailscale's own app. They get as far as the page for the code: the secret of this device stays in the app.
type proxy struct {
	host atomic.Pointer[string]
	call func(ctx context.Context, host string) (net.Conn, error)
}

func (p *proxy) lead(host string) {
	host = strings.ToLower(host)
	p.host.Store(&host)
}

func (p *proxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	host := *p.host.Load()
	if host == "" || r.Method != http.MethodConnect || !strings.EqualFold(r.Host, host+":443") {
		http.Error(w, "", http.StatusForbidden)
		return
	}
	ctx, end := context.WithTimeout(r.Context(), 20*time.Second)
	defer end()
	there, err := p.call(ctx, host)
	if err != nil {
		http.Error(w, "", http.StatusBadGateway)
		return
	}
	defer there.Close()
	here, sent, err := http.NewResponseController(w).Hijack()
	if err != nil {
		return
	}
	defer here.Close()
	_ = here.SetDeadline(time.Time{})
	if _, err := io.WriteString(here, "HTTP/1.1 200 Connected\r\n\r\n"); err != nil {
		return
	}
	done := make(chan struct{}, 2)
	pass := func(to net.Conn, from io.Reader) {
		_, _ = io.Copy(to, from)
		// The other way may still have something to say.
		if half, ok := to.(interface{ CloseWrite() error }); ok {
			_ = half.CloseWrite()
		} else {
			_ = to.Close()
		}
		done <- struct{}{}
	}
	go pass(there, sent)
	go pass(here, there)
	<-done
	<-done
}

func serverFor(p *proxy) *http.Server {
	return &http.Server{Handler: p, ReadHeaderTimeout: 10 * time.Second, IdleTimeout: time.Minute, MaxHeaderBytes: 16 << 10, ErrorLog: log.Default()}
}
