//go:build android

package main

// Android keeps the list of its networks and the names of servers from programs like this one. These are Tailscale's
// own ways around that; tsnet does not bring them along by itself.
import _ "tailscale.com/feature/androidbin"
