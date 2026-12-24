package network

import (
	"errors"
	"testing"

	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
)

func TestWhatIsMissing(t *testing.T) {
	names := &ipnstate.TailnetStatus{MagicDNSEnabled: true}
	for _, c := range []struct {
		st   *ipnstate.Status
		err  error
		want State
	}{
		{nil, errors.New("x"), State{Is: "problem", Text: "status"}},
		{&ipnstate.Status{BackendState: "NeedsLogin"}, nil, State{Is: "starting"}},
		{&ipnstate.Status{BackendState: "NeedsLogin", AuthURL: "https://login.example/a"}, nil, State{Is: "sign-in", URL: "https://login.example/a"}},
		{&ipnstate.Status{BackendState: "NeedsMachineAuth"}, nil, State{Is: "approve"}},
		{&ipnstate.Status{BackendState: "Running", CurrentTailnet: names}, nil, State{Is: "names-off"}},
		{&ipnstate.Status{BackendState: "Running", CurrentTailnet: &ipnstate.TailnetStatus{}, CertDomains: []string{"a.ts.net"}}, nil, State{Is: "names-off"}},
		{&ipnstate.Status{BackendState: "Running", CurrentTailnet: names, CertDomains: []string{"a.ts.net"}}, nil, State{Is: "ready", Name: "a.ts.net"}},
	} {
		if got := stateOf(c.st, c.err); got != c.want {
			t.Errorf("got %+v, want %+v", got, c.want)
		}
	}
}

func TestOnlyTheSameUser(t *testing.T) {
	if !sameUser(7, &tailcfg.Node{User: 7}) || sameUser(7, &tailcfg.Node{User: 8}) || sameUser(7, &tailcfg.Node{User: 7, Tags: []string{"tag:x"}}) || sameUser(0, &tailcfg.Node{}) {
		t.Fatal("wrong device let in")
	}
}
