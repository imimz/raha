package core

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"time"

	"github.com/sagernet/sing-box/adapter"
	"github.com/sagernet/sing-box/log"
	M "github.com/sagernet/sing/common/metadata"
	N "github.com/sagernet/sing/common/network"
	"github.com/sagernet/sing/common/pipe"
)

// route opens a connection through the core's own rules, as if it had come in at the inbound of this name.
func (c *Box) route(inbound, user string) func(ctx context.Context, network, addr string) (net.Conn, error) {
	return func(ctx context.Context, _, addr string) (net.Conn, error) {
		if c.ctx.Err() != nil {
			return nil, errClosed
		}
		near, far := pipe.Pipe()
		meta := adapter.InboundContext{Inbound: inbound, InboundType: "mixed", User: user, Network: N.NetworkTCP, Destination: M.ParseSocksaddr(addr)}
		go c.router.RouteConnectionEx(log.ContextWithNewID(c.ctx), far, meta, func(error) { near.Close(); far.Close() })
		return near, nil
	}
}

func (c *Box) client(inbound, user string) *http.Client {
	return &http.Client{
		Transport: &http.Transport{
			DialContext: c.route(inbound, user), MaxConnsPerHost: 1, TLSHandshakeTimeout: dialTimeout, TLSClientConfig: &tls.Config{},
		},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

// Delay is how long a server takes to answer, in ms; -1 if it does not. What is timed is one request and its
// answer on a connection that is already open, the same as in Raha for Windows (src/lib/probe.js).
func (c *Box) Delay(inbound string, user string, url string, timeout int32) int32 {
	best := int32(-1)
	onOwnStack(func() error {
		ctx, cancel := context.WithTimeout(c.ctx, time.Duration(timeout)*time.Millisecond)
		defer cancel()
		client := c.client(inbound, user)
		defer client.CloseIdleConnections()
		for i := 0; i < 3; i++ {
			var start time.Time
			trace := &httptrace.ClientTrace{GotConn: func(httptrace.GotConnInfo) { start = time.Now() }}
			req, err := http.NewRequestWithContext(httptrace.WithClientTrace(ctx, trace), http.MethodGet, url, nil)
			if err != nil {
				return err
			}
			res, err := client.Do(req)
			if err != nil {
				return err
			}
			io.Copy(io.Discard, io.LimitReader(res.Body, 1<<20))
			res.Body.Close()
			if res.StatusCode >= 400 {
				return errors.New(res.Status)
			}
			ms := max(1, int32(time.Since(start).Milliseconds()))
			if best < 0 || ms < best {
				best = ms
			}
		}
		return nil
	})
	return best
}

// Get reads a small page through the core.
func (c *Box) Get(inbound string, user string, url string, timeout int32) (string, error) {
	var body string
	err := onOwnStack(func() error {
		ctx, cancel := context.WithTimeout(c.ctx, time.Duration(timeout)*time.Millisecond)
		defer cancel()
		client := c.client(inbound, user)
		defer client.CloseIdleConnections()
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
		if err != nil {
			return err
		}
		res, err := client.Do(req)
		if err != nil {
			return err
		}
		defer res.Body.Close()
		b, err := io.ReadAll(io.LimitReader(res.Body, 65536))
		if res.StatusCode >= 400 {
			return fmt.Errorf("status %d", res.StatusCode)
		}
		body = string(b)
		return err
	})
	return body, err
}
