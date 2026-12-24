package network

import (
	"context"
	"errors"
	"net"
	"strings"
	"time"

	"tailscale.com/ipn/ipnstate"
)

// The other side: a phone that calls the computer. Nothing listens in the network here.

// Watch says how it is until ctx ends. "ready" = signed in and connected.
func (n *Network) Watch(ctx context.Context) {
	for silent := 0; ; {
		st, err := n.look(ctx, &silent)
		if ctx.Err() != nil {
			return
		}
		now := stateOf(st, err)
		// HTTPS names are the business of the computer that is called.
		if now.Is == "names-off" || now.Is == "ready" {
			now = State{Is: "ready"}
		}
		n.tell(now)
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Second):
		}
	}
}

// Call connects to the HTTPS port of a computer of the same user, by its full name in the private network. Nobody
// else is ever called, and nothing outside of the private network, whatever name is given.
func (n *Network) Call(ctx context.Context, host string) (net.Conn, error) {
	at := ""
	// Just connected, it takes a moment until the network says which computers there are.
	for try := 0; at == ""; try++ {
		st, err := n.client.Status(ctx)
		if err != nil {
			return nil, err
		}
		if at, err = addressOf(st, host); err == nil {
			break
		}
		if try == 12 {
			return nil, err
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(250 * time.Millisecond):
		}
	}
	return n.server.Dial(ctx, "tcp", net.JoinHostPort(at, "443"))
}

func addressOf(st *ipnstate.Status, host string) (string, error) {
	if st.Self != nil && st.Self.UserID != 0 && host != "" {
		for _, p := range st.Peer {
			tagged := p.Tags != nil && p.Tags.Len() > 0
			if strings.EqualFold(strings.TrimSuffix(p.DNSName, "."), host) && p.UserID == st.Self.UserID && !tagged && len(p.TailscaleIPs) > 0 {
				return p.TailscaleIPs[0].String(), nil
			}
		}
	}
	return "", errors.New("no computer of the user has this name")
}

// Moved looks at once how this device is connected now, after it changed from one network to another.
func (n *Network) Moved() {
	if m, ok := n.server.Sys().NetMon.GetOK(); ok {
		m.InjectEvent()
	}
}
