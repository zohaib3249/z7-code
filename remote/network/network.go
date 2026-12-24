// Package network makes this app a device of its own in the user's private network (Tailscale), with their library
// tsnet. It only listens, and only for devices of the same user. See "Phone and other devices" in docs/design.md.
package network

import (
	"context"
	"errors"
	"net"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/envknob"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
)

// State says how it is. Is: "starting", "sign-in" (URL), "approve" (URL), "names-off", "certificate", "ready" (Name), "problem" (Text).
type State struct {
	Is   string `json:"is"`
	URL  string `json:"url,omitempty"`
	Name string `json:"name,omitempty"`
	Text string `json:"text,omitempty"`
}

type Network struct {
	server *tsnet.Server
	client *local.Client
	last   State
	say    func(State)
}

// Join starts and returns at once. dir holds the key of this device; nobody else may read it.
func Join(dir, name string, say func(State)) (*Network, error) {
	envknob.SetNoLogsNoSupport()
	quiet := func(string, ...any) {}
	n := &Network{say: say, server: &tsnet.Server{Dir: dir, Hostname: name, Logf: quiet, UserLogf: quiet}}
	n.tell(State{Is: "starting"})
	if err := n.server.Start(); err != nil {
		return nil, err
	}
	client, err := n.server.LocalClient()
	n.client = client
	return n, err
}

// Follow says how it is until ctx ends, and gives serve the way in once the user has signed in and the network gives
// out HTTPS names. Without HTTPS there is none.
func (n *Network) Follow(ctx context.Context, serve func(net.Listener)) {
	open := false
	for silent := 0; ; {
		pause := 2 * time.Second
		st, err := n.look(ctx, &silent)
		if ctx.Err() != nil {
			return
		}
		now := stateOf(st, err)
		if now.Is == "ready" && n.last != now {
			n.tell(State{Is: "certificate"})
			// Now, so the first page on the phone doesn't have to wait for it.
			if _, _, err := n.client.CertPair(ctx, now.Name); err != nil {
				now, pause = State{Is: "problem", Text: "certificate"}, 30*time.Second
			} else if !open {
				if way, err := n.server.ListenTLS("tcp", ":443"); err != nil {
					now, pause = State{Is: "problem", Text: "listen"}, 10*time.Second
				} else {
					open = true
					go serve(way)
				}
			}
		}
		n.tell(now)
		select {
		case <-ctx.Done():
			return
		case <-time.After(pause):
		}
	}
}

// look asks how it is. A sign-in that ran out later gets no new address by itself, so that is asked for here.
func (n *Network) look(ctx context.Context, silent *int) (*ipnstate.Status, error) {
	st, err := n.client.StatusWithoutPeers(ctx)
	if *silent++; st == nil || st.BackendState != "NeedsLogin" || st.AuthURL != "" {
		*silent = 0
	} else if *silent%5 == 0 {
		_ = n.client.StartLoginInteractive(ctx)
	}
	return st, err
}

func stateOf(st *ipnstate.Status, err error) State {
	switch {
	case err != nil || st == nil:
		return State{Is: "problem", Text: "status"}
	case st.BackendState == "NeedsMachineAuth":
		return State{Is: "approve"}
	case st.BackendState != "Running" && st.AuthURL != "":
		return State{Is: "sign-in", URL: st.AuthURL}
	case st.BackendState != "Running" || st.CurrentTailnet == nil:
		return State{Is: "starting"}
	case !st.CurrentTailnet.MagicDNSEnabled || len(st.CertDomains) == 0:
		return State{Is: "names-off"}
	default:
		return State{Is: "ready", Name: st.CertDomains[0]}
	}
}

// Who says which device of the user calls. An error for everybody else: other people of the network, and machines
// that belong to nobody.
func (n *Network) Who(ctx context.Context, address string) (string, error) {
	caller, err := n.client.WhoIs(ctx, address)
	if err != nil {
		return "", err
	}
	st, err := n.client.StatusWithoutPeers(ctx)
	if err != nil {
		return "", err
	}
	if caller.Node == nil || st.Self == nil || !sameUser(st.Self.UserID, caller.Node) {
		return "", errors.New("not a device of the user")
	}
	return caller.Node.ComputedName, nil
}

func sameUser(me tailcfg.UserID, node *tailcfg.Node) bool {
	return me != 0 && node.User == me && !node.IsTagged()
}

// Leave signs out: this app is no longer in the network.
func (n *Network) Leave(ctx context.Context) error { return n.client.Logout(ctx) }

func (n *Network) Close() error { return n.server.Close() }

func (n *Network) tell(s State) {
	if s != n.last {
		n.last = s
		n.say(s)
	}
}
