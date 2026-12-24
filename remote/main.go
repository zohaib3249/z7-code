// The way from the user's phone to this computer: a device of its own in the private network that passes everything on
// to the listener of Z7 Code. Started by the backend (backend/src/link/helper.ts), never by hand.
//
// Orders come on the standard input, a line of JSON each; the first one says where and to whom. When it closes, this
// ends. How it is goes to the standard output, a line of JSON each time it changes.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"time"

	"z7/remote/network"
)

type start struct {
	Dir    string `json:"dir"`
	Name   string `json:"name"`
	To     string `json:"to"`
	Secret string `json:"secret"`
}

const (
	helperHeader = "X-Z7-Helper"
	deviceHeader = "X-Z7-Device"
)

func main() {
	log.SetOutput(io.Discard)
	in := bufio.NewScanner(os.Stdin)
	var s start
	if !in.Scan() || json.Unmarshal(in.Bytes(), &s) != nil || s.Dir == "" || s.Secret == "" {
		os.Exit(2)
	}
	to, err := url.Parse(s.To)
	if err != nil || to.Scheme != "http" || to.Hostname() != "127.0.0.1" {
		os.Exit(2)
	}
	out := json.NewEncoder(os.Stdout)
	ctx, stop := context.WithCancel(context.Background())
	n, err := network.Join(s.Dir, s.Name, func(state network.State) { _ = out.Encode(state) })
	if err != nil {
		_ = out.Encode(network.State{Is: "problem", Text: "start"})
		os.Exit(1)
	}
	go n.Follow(ctx, func(way net.Listener) { _ = serverFor(n.Who, to, s.Secret).Serve(way) })
	for in.Scan() {
		if in.Text() == `{"do":"leave"}` {
			bye, end := context.WithTimeout(ctx, 10*time.Second)
			_ = n.Leave(bye)
			end()
			break
		}
	}
	stop()
	go func() {
		time.Sleep(2 * time.Second)
		os.Exit(0)
	}()
	_ = n.Close()
}

// serverFor passes on what devices of the user ask, and says which one it is. The secret shows the listener that it comes from here.
func serverFor(who func(context.Context, string) (string, error), to *url.URL, secret string) *http.Server {
	pass := &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(to)
			r.Out.Host = r.In.Host
			r.Out.Header.Set(helperHeader, secret)
		},
		// Never through a proxy that is set for this computer.
		Transport:     &http.Transport{DialContext: (&net.Dialer{Timeout: 5 * time.Second}).DialContext, DisableCompression: true, IdleConnTimeout: 30 * time.Second},
		FlushInterval: -1,
		ErrorLog:      log.Default(),
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			http.Error(w, "Z7 Code does not answer. Look at the computer it runs on.", http.StatusBadGateway)
		},
	}
	return &http.Server{
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
		MaxHeaderBytes:    16 << 10,
		ErrorLog:          log.Default(),
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			device, err := who(r.Context(), r.RemoteAddr)
			if err != nil {
				http.Error(w, "This computer only answers devices that are signed in to Tailscale with the same account.", http.StatusForbidden)
				return
			}
			r.Header.Del(helperHeader)
			r.Header.Set(deviceHeader, url.QueryEscape(device))
			pass.ServeHTTP(w, r)
		}),
	}
}
