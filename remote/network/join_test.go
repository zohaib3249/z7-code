package network

import (
	"context"
	"net"
	"net/http/httptest"
	"testing"
	"time"

	"tailscale.com/tstest/integration"
	"tailscale.com/tstest/integration/testcontrol"
)

// Against a made-up Tailscale on 127.0.0.1 that comes with the library. No real network is joined.
func TestSaysWhatIsMissingUntilItIsIn(t *testing.T) {
	control := &testcontrol.Server{RequireAuth: true, DERPMap: integration.RunDERPAndSTUN(t, func(string, ...any) {}, "127.0.0.1"), Logf: func(string, ...any) {}}
	control.HTTPTestServer = httptest.NewUnstartedServer(control)
	control.HTTPTestServer.Start()
	defer control.HTTPTestServer.Close()
	t.Setenv("TS_CONTROL_URL", control.HTTPTestServer.URL)

	said := make(chan State, 20)
	n, err := Join(t.TempDir(), "z7-code", func(s State) { said <- s })
	if err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(context.Background())
	defer n.Close()
	defer stop()
	go n.Follow(ctx, func(net.Listener) { t.Error("a way in without HTTPS") })
	next := func(is string) State {
		for {
			select {
			case s := <-said:
				if s.Is == is {
					return s
				}
				t.Log("on the way:", s)
			case <-time.After(30 * time.Second):
				t.Fatalf("never said %q", is)
			}
		}
	}
	in := next("sign-in")
	if !control.CompleteAuth(in.URL) {
		t.Fatal("no address to sign in at:", in.URL)
	}
	next("names-off")
	time.Sleep(3 * time.Second)
	if len(said) > 0 {
		t.Fatal("it went on without HTTPS:", <-said)
	}
}

func TestAnswersOnlyDevicesOfTheSameUser(t *testing.T) {
	for _, same := range []bool{true, false} {
		control := &testcontrol.Server{AllNodesSameUser: same, DERPMap: integration.RunDERPAndSTUN(t, func(string, ...any) {}, "127.0.0.1"), Logf: func(string, ...any) {}}
		control.HTTPTestServer = httptest.NewUnstartedServer(control)
		control.HTTPTestServer.Start()
		defer control.HTTPTestServer.Close()
		t.Setenv("TS_CONTROL_URL", control.HTTPTestServer.URL)
		ctx, stop := context.WithTimeout(context.Background(), 40*time.Second)
		defer stop()
		join := func(name string) *Network {
			n, err := Join(t.TempDir(), name, func(State) {})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { n.Close() })
			if _, err := n.server.Up(ctx); err != nil {
				t.Fatal(err)
			}
			return n
		}
		app, phone := join("z7-code"), join("phone")
		way, err := app.server.Listen("tcp", ":80")
		if err != nil {
			t.Fatal(err)
		}
		ip, _ := app.server.TailscaleIPs()
		go func() {
			if c, err := phone.server.Dial(ctx, "tcp", ip.String()+":80"); err == nil {
				defer c.Close()
				<-ctx.Done()
			}
		}()
		c, err := way.Accept()
		if err != nil {
			t.Fatal(err)
		}
		name, err := app.Who(ctx, c.RemoteAddr().String())
		c.Close()
		if same && (err != nil || name != "phone") || !same && err == nil {
			t.Fatalf("same user %v: %q, %v", same, name, err)
		}
	}
}
