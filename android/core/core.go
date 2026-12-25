// Package core is the part of sing-box that Raha for Android uses: start it with a configuration, give it the
// phone's tunnel and networks, and ask through it how fast a server answers. Everything crossing to Java is
// text or a number, so that the two sides share no types.
package core

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"runtime/debug"
	"sync"
	"time"

	box "github.com/sagernet/sing-box"
	"github.com/sagernet/sing-box/adapter"
	"github.com/sagernet/sing-box/common/trafficcontrol"
	C "github.com/sagernet/sing-box/constant"
	"github.com/sagernet/sing-box/dns"
	"github.com/sagernet/sing-box/experimental/deprecated"
	"github.com/sagernet/sing-box/include"
	"github.com/sagernet/sing-box/option"
	sjson "github.com/sagernet/sing/common/json"
	"github.com/sagernet/sing/service"
	"github.com/sagernet/sing/service/filemanager"
	"github.com/sagernet/sing/service/pause"
)

// Host is what the core needs from Android.
type Host interface {
	// OpenTun gets a tunOptions as JSON and returns the file descriptor of the tunnel. Java keeps its own copy open.
	OpenTun(options string) (int32, error)
	// Protect keeps a socket of the core out of the tunnel.
	Protect(fd int32) error
	// Networks returns the present networks as JSON: { "default": index or -1, "list": [network] }.
	Networks() (string, error)
	// Lookup resolves a name on the network outside the tunnel; network is "ip4" or "ip6", the answer one address per line.
	Lookup(network string, name string) (string, error)
	Log(line string)
}

var workDir string

// Setup must be called once, before anything else.
func Setup(dir string, tmp string) error {
	workDir = dir
	debug.SetTraceback("all")
	os.Setenv("TMPDIR", tmp)
	return os.MkdirAll(dir, 0o700)
}

// Version of sing-box in here.
func Version() string { return C.Version }

// Box is one running sing-box.
type Box struct {
	ctx     context.Context
	cancel  context.CancelFunc
	box     *box.Box
	host    *platform
	traffic *trafficcontrol.Manager
	pause   pause.Manager
	router  adapter.Router
	log     *os.File
	closing sync.Once
}

func parse(ctx context.Context, config string) (option.Options, error) {
	return sjson.UnmarshalExtendedContext[option.Options](ctx, []byte(config))
}

func baseContext(host *platform) context.Context {
	transports := include.DNSTransportRegistry()
	dns.RegisterTransport[option.LocalDNSServerOptions](transports, C.DNSTypeLocal, host.newLocalDNS)
	ctx := filemanager.WithDefault(context.Background(), workDir, os.TempDir(), os.Getuid(), os.Getgid())
	ctx = box.Context(ctx, include.InboundRegistry(), include.OutboundRegistry(), include.EndpointRegistry(), transports, include.ServiceRegistry(), include.CertificateProviderRegistry())
	return deprecated.ContextWithCollector(service.ExtendContext(ctx))
}

var logAccess sync.Mutex

func build(config string, host *platform) (*Box, error) {
	ctx, cancel := context.WithCancel(baseContext(host))
	service.MustRegister[adapter.PlatformInterface](ctx, host)
	options, err := parse(ctx, config)
	if err != nil {
		cancel()
		return nil, err
	}
	// sing-box offers apps a log that is always written in full detail, for every connection. That costs a phone's battery,
	// so it gets an ordinary "stderr" instead, which keeps to the level asked for and ends up in host.Log.
	read, write, err := os.Pipe()
	if err != nil {
		cancel()
		return nil, err
	}
	if options.Log == nil {
		options.Log = &option.LogOptions{}
	}
	options.Log.Output, options.Log.DisableColor = "stderr", true
	logAccess.Lock()
	stderr := os.Stderr
	os.Stderr = write
	b, err := box.New(box.Options{Context: ctx, Options: options})
	os.Stderr = stderr
	logAccess.Unlock()
	go host.readLog(read)
	if err != nil {
		cancel()
		write.Close()
		return nil, err
	}
	c := &Box{
		ctx: ctx, cancel: cancel, box: b, host: host, log: write, traffic: trafficcontrol.NewManager(),
		pause:  service.FromContext[pause.Manager](ctx),
		router: service.FromContext[adapter.Router](ctx),
	}
	c.router.AppendTracker(c.traffic)
	return c, nil
}

// Check says what is wrong with a configuration, without starting it.
func Check(config string) error {
	return onOwnStack(func() error {
		c, err := build(config, &platform{})
		if err != nil {
			return err
		}
		return c.Close()
	})
}

// Go code called from a Java thread runs on that thread's small stack, which some Android versions
// do not take well (golang/go#68760); a goroutine has a stack of its own.
func onOwnStack(f func() error) error {
	done := make(chan error, 1)
	go func() { done <- f() }()
	return <-done
}

// Start runs sing-box with this configuration.
func Start(config string, host Host) (*Box, error) {
	var c *Box
	err := onOwnStack(func() (err error) {
		if c, err = build(config, &platform{host: host}); err != nil {
			return err
		}
		if err = c.box.Start(); err != nil {
			c.Close()
			c = nil
		}
		return err
	})
	return c, err
}

// Close stops it. More than once does no harm.
func (c *Box) Close() error {
	var err error
	c.closing.Do(func() {
		err = onOwnStack(func() error {
			c.cancel()
			defer c.log.Close()
			return c.box.Close()
		})
	})
	return err
}

// NetworkChanged is to be called when the phone moves to another network.
func (c *Box) NetworkChanged() {
	go c.host.refresh()
}

// Sleep and Wake follow the phone's deep sleep, so that no timer of the core keeps it awake.
func (c *Box) Sleep() {
	if c.pause != nil {
		c.box.CloseIdleConnections()
		c.pause.DevicePause()
	}
}

// Wake ends Sleep.
func (c *Box) Wake() {
	if c.pause != nil {
		c.pause.DeviceWake()
	}
}

// Traffic since the start, as JSON: { up, down, open }.
func (c *Box) Traffic() string {
	up, down := c.traffic.Total()
	b, _ := json.Marshal(map[string]int64{"up": up, "down": down, "open": int64(c.traffic.ConnectionsLen())})
	return string(b)
}

// ActiveServer is the server a group is using at the moment, as its tag.
func (c *Box) ActiveServer(group string) string {
	outbounds := service.FromContext[adapter.OutboundManager](c.ctx)
	if o, ok := outbounds.Outbound(group); ok {
		if g, isGroup := o.(adapter.OutboundGroup); isGroup {
			if now := g.Selected("tcp"); now != nil {
				return now.Tag()
			}
		}
	}
	return ""
}

var errClosed = errors.New("closed")

const dialTimeout = 15 * time.Second
