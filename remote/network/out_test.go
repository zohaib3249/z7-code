package network

import (
	"context"
	"io"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"tailscale.com/tstest/integration"
	"tailscale.com/tstest/integration/testcontrol"
)

// Against the made-up Tailscale of join_test.go.
func TestThePhoneReachesOnlyAComputerOfTheSameUser(t *testing.T) {
	for _, same := range []bool{true, false} {
		control := &testcontrol.Server{AllNodesSameUser: same, MagicDNSDomain: "made-up.ts.net", DERPMap: integration.RunDERPAndSTUN(t, func(string, ...any) {}, "127.0.0.1"), Logf: func(string, ...any) {}}
		control.HTTPTestServer = httptest.NewUnstartedServer(control)
		control.HTTPTestServer.Start()
		defer control.HTTPTestServer.Close()
		t.Setenv("TS_CONTROL_URL", control.HTTPTestServer.URL)
		ctx, stop := context.WithTimeout(context.Background(), 40*time.Second)
		defer stop()
		join := func(name string, say func(State)) *Network {
			n, err := Join(t.TempDir(), name, say)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { n.Close() })
			return n
		}
		computer := join("z7-code", func(State) {})
		up, err := computer.server.Up(ctx)
		if err != nil {
			t.Fatal(err)
		}
		way, err := computer.server.Listen("tcp", ":443")
		if err != nil {
			t.Fatal(err)
		}
		go func() {
			if c, err := way.Accept(); err == nil {
				_, _ = io.WriteString(c, "hello")
				c.Close()
			}
		}()

		ready := make(chan bool, 1)
		phone := join("phone", func(s State) {
			if s.Is == "ready" {
				ready <- true
			}
		})
		go phone.Watch(ctx)
		select {
		case <-ready:
		case <-ctx.Done():
			t.Fatal("never ready")
		}
		phone.Moved()

		host := strings.TrimSuffix(up.Self.DNSName, ".")
		if host == "" {
			t.Fatal("the computer has no name")
		}
		c, err := phone.Call(ctx, host)
		if !same {
			st, _ := phone.client.Status(ctx)
			if err == nil || len(st.Peer) != 1 {
				t.Fatal("called a computer of somebody else, or does not know of it:", err, st.Peer)
			}
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		if said, _ := io.ReadAll(c); string(said) != "hello" {
			t.Fatalf("%q", said)
		}
		for _, other := range []string{"", "example.com", "127.0.0.1", "z7-code", "phone.made-up.ts.net"} {
			if _, err := phone.Call(ctx, other); err == nil {
				t.Error("called", other)
			}
		}
	}
}
