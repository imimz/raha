package core

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/netip"
	"os"
	"strings"
	"sync"
	"syscall"
	"unsafe"

	"github.com/sagernet/sing-box/adapter"
	C "github.com/sagernet/sing-box/constant"
	"github.com/sagernet/sing-box/dns"
	"github.com/sagernet/sing-box/log"
	"github.com/sagernet/sing-box/option"
	tun "github.com/sagernet/sing-tun"
	"github.com/sagernet/sing/common/control"
	"github.com/sagernet/sing/common/logger"
	"github.com/sagernet/sing/common/x/list"

	mDNS "github.com/miekg/dns"
	"golang.org/x/sys/unix"
)

var errNone = errors.New("not available on Android")

// platform answers the core's questions about the phone, by way of Host.
type platform struct {
	host     Host // nil when a configuration is only checked
	networks adapter.NetworkManager
	monitor  *monitor
	address  []netip.Addr
}

type network struct {
	Index     int      `json:"index"`
	MTU       int      `json:"mtu"`
	Name      string   `json:"name"`
	Addresses []string `json:"addresses"`
	Type      string   `json:"type"`
	DNS       []string `json:"dns"`
	Metered   bool     `json:"metered"`
}
type networkList struct {
	Default int       `json:"default"`
	List    []network `json:"list"`
}
type tunOptions struct {
	Address []string `json:"address"`
	Routes  []string `json:"routes"`
	DNS     []string `json:"dns"`
	MTU     int      `json:"mtu"`
	Include []string `json:"include"`
	Exclude []string `json:"exclude"`
}

func (p *platform) read() (networkList, error) {
	out := networkList{Default: -1}
	if p.host == nil {
		return out, nil
	}
	text, err := p.host.Networks()
	if err == nil {
		err = json.Unmarshal([]byte(text), &out)
	}
	return out, err
}

func (p *platform) refresh() {
	if p.monitor != nil {
		p.monitor.update()
	}
}

func (p *platform) Initialize(m adapter.NetworkManager) error   { p.networks = m; return nil }
func (p *platform) UsePlatformAutoDetectInterfaceControl() bool { return true }
func (p *platform) AutoDetectInterfaceControl(fd int) error {
	if p.host == nil {
		return nil
	}
	return p.host.Protect(int32(fd))
}
func (p *platform) UsePlatformInterface() bool { return true }

func texts[T interface{ String() string }](l []T) []string {
	out := make([]string, 0, len(l))
	for _, x := range l {
		out = append(out, x.String())
	}
	return out
}

func (p *platform) OpenInterface(o *tun.Options, _ option.TunPlatformOptions) (tun.Tun, error) {
	if p.host == nil {
		return nil, os.ErrInvalid
	}
	routes, err := o.BuildAutoRouteRanges(true)
	if err != nil {
		return nil, err
	}
	servers, err := o.DNSServerAddress()
	if err != nil {
		return nil, err
	}
	text, err := json.Marshal(tunOptions{
		Address: append(texts(o.Inet4Address), texts(o.Inet6Address)...), Routes: texts(routes), DNS: texts(servers),
		MTU: int(o.MTU), Include: o.IncludePackage, Exclude: o.ExcludePackage,
	})
	if err != nil {
		return nil, err
	}
	fd, err := p.host.OpenTun(string(text))
	if err != nil {
		return nil, err
	}
	if o.Name, err = tunName(fd); err != nil {
		return nil, err
	}
	o.InterfaceMonitor.RegisterMyInterface(o.Name)
	if o.FileDescriptor, err = syscall.Dup(int(fd)); err != nil {
		return nil, err
	}
	for _, x := range append(append([]netip.Prefix{}, o.Inet4Address...), o.Inet6Address...) {
		p.address = append(p.address, x.Addr())
	}
	return tun.New(*o)
}

func tunName(fd int32) (string, error) {
	var ifr [unix.IFNAMSIZ + 64]byte
	if _, _, errno := unix.Syscall(unix.SYS_IOCTL, uintptr(fd), uintptr(unix.TUNGETIFF), uintptr(unsafe.Pointer(&ifr[0]))); errno != 0 {
		return "", errno
	}
	return unix.ByteSliceToString(ifr[:]), nil
}

func (p *platform) ProcessPlatformOptions(option.TunPlatformOptions) error { return nil }
func (p *platform) MyInterfaceAddress() []netip.Addr                       { return p.address }
func (p *platform) UsePlatformDefaultInterfaceMonitor() bool               { return true }
func (p *platform) CreateDefaultInterfaceMonitor(l logger.Logger) tun.DefaultInterfaceMonitor {
	p.monitor = &monitor{platform: p, logger: l}
	return p.monitor
}
func (p *platform) UsePlatformNetworkInterfaces() bool { return true }

var types = map[string]C.InterfaceType{"wifi": C.InterfaceTypeWIFI, "cellular": C.InterfaceTypeCellular, "ethernet": C.InterfaceTypeEthernet}

func (p *platform) NetworkInterfaces() ([]adapter.NetworkInterface, error) {
	l, err := p.read()
	if err != nil {
		return nil, err
	}
	var out []adapter.NetworkInterface
	seen := map[string]bool{}
	for _, n := range l.List {
		if seen[n.Name] {
			continue
		}
		seen[n.Name] = true
		i := adapter.NetworkInterface{
			Interface: control.Interface{Index: n.Index, MTU: n.MTU, Name: n.Name, Flags: net.FlagUp | net.FlagRunning | net.FlagMulticast},
			Type:      C.InterfaceTypeOther, DNSServers: n.DNS, Expensive: n.Metered,
		}
		if t, ok := types[n.Type]; ok {
			i.Type = t
		}
		for _, a := range n.Addresses {
			if prefix, err := netip.ParsePrefix(a); err == nil {
				i.Addresses = append(i.Addresses, prefix)
			}
		}
		out = append(out, i)
	}
	return out, nil
}

func (p *platform) UnderNetworkExtension() bool              { return false }
func (p *platform) UnderAppStore() bool                      { return false }
func (p *platform) NetworkExtensionIncludeAllNetworks() bool { return false }
func (p *platform) ClearDNSCache()                           {}
func (p *platform) RequestPermissionForWIFIState() error     { return nil }
func (p *platform) UsePlatformWIFIMonitor() bool             { return true }
func (p *platform) ReadWIFIState(context.Context) adapter.WIFIState {
	return adapter.WIFIState{}
}
func (p *platform) UsePlatformConnectionOwnerFinder() bool { return true }
func (p *platform) FindConnectionOwner(*adapter.FindConnectionOwnerRequest) (*adapter.ConnectionOwner, error) {
	return &adapter.ConnectionOwner{UserId: -1}, nil
}
func (p *platform) UsePlatformNotification() bool                             { return true }
func (p *platform) SendNotification(*adapter.Notification) error              { return nil }
func (p *platform) CancelNotification(string, int32) error                    { return nil }
func (p *platform) UsePlatformNeighborResolver() bool                         { return true }
func (p *platform) StartNeighborMonitor(adapter.NeighborUpdateListener) error { return nil }
func (p *platform) CloseNeighborMonitor(adapter.NeighborUpdateListener) error { return nil }
func (p *platform) UsePlatformShell() bool                                    { return false }
func (p *platform) CheckPlatformShell() error                                 { return errNone }
func (p *platform) LookupUser(string) (*adapter.PlatformUser, error)          { return nil, errNone }
func (p *platform) LookupSFTPServer() (string, error)                         { return "", errNone }
func (p *platform) ReadSystemSSHHostKey() ([]byte, error)                     { return nil, errNone }
func (p *platform) TailscaleHostname() string                                 { return "" }
func (p *platform) UsePlatformBridge() bool                                   { return false }
func (p *platform) CreateBridge(adapter.BridgeOptions) (adapter.BridgeSession, error) {
	return nil, errNone
}
func (p *platform) OpenShellSession(*adapter.PlatformUser, string, []string, string, int32, int32) (adapter.ShellSession, error) {
	return nil, errNone
}

// readLog hands the core's log on, line by line.
func (p *platform) readLog(r *os.File) {
	defer r.Close()
	lines := bufio.NewScanner(r)
	lines.Buffer(nil, 1<<20)
	for lines.Scan() {
		if p.host != nil {
			p.host.Log(lines.Text())
		}
	}
	io.Copy(io.Discard, r)
}

// --- which network is in use ---

type monitor struct {
	*platform
	logger    logger.Logger
	access    sync.Mutex
	updating  sync.Mutex
	callbacks list.List[tun.DefaultInterfaceUpdateCallback]
	current   *control.Interface
	started   bool
	mine      []string
}

func (m *monitor) Start() error { m.update(); return nil }
func (m *monitor) Close() error { return nil }
func (m *monitor) update() {
	m.updating.Lock()
	defer m.updating.Unlock()
	l, err := m.read()
	if err != nil {
		m.logger.Error("reading the networks: ", err)
		return
	}
	if err = m.networks.UpdateInterfaces(); err != nil {
		m.logger.Error("update interfaces: ", err)
	}
	var now *control.Interface
	if l.Default >= 0 {
		if now, err = m.networks.InterfaceFinder().ByIndex(l.Default); err != nil {
			m.logger.Error("find the network in use: ", err)
			return
		}
	}
	m.access.Lock()
	before := m.current
	same := m.started && (now == nil && before == nil || now != nil && before != nil && now.Name == before.Name && now.Index == before.Index)
	m.current = now
	m.started = true
	callbacks := m.callbacks.Array()
	m.access.Unlock()
	if same {
		return
	}
	for _, f := range callbacks {
		f(now, 0)
	}
}
func (m *monitor) DefaultInterface() *control.Interface {
	m.access.Lock()
	defer m.access.Unlock()
	return m.current
}
func (m *monitor) OverrideAndroidVPN() bool { return false }
func (m *monitor) AndroidVPNEnabled() bool  { return false }
func (m *monitor) RegisterCallback(f tun.DefaultInterfaceUpdateCallback) *list.Element[tun.DefaultInterfaceUpdateCallback] {
	m.access.Lock()
	defer m.access.Unlock()
	return m.callbacks.PushBack(f)
}
func (m *monitor) UnregisterCallback(e *list.Element[tun.DefaultInterfaceUpdateCallback]) {
	m.access.Lock()
	defer m.access.Unlock()
	m.callbacks.Remove(e)
}
func (m *monitor) RegisterMyInterface(name string) {
	m.access.Lock()
	defer m.access.Unlock()
	m.mine = append(m.mine, name)
}
func (m *monitor) MyInterfaces() []string {
	m.access.Lock()
	defer m.access.Unlock()
	return m.mine
}

// --- the phone's own DNS ---

type localDNS struct {
	dns.TransportAdapter
	host Host
}

func (p *platform) newLocalDNS(_ context.Context, _ log.ContextLogger, tag string, o option.LocalDNSServerOptions) (adapter.DNSTransport, error) {
	return &localDNS{dns.NewTransportAdapterWithLocalOptions(C.DNSTypeLocal, tag, o), p.host}, nil
}
func (d *localDNS) Start(adapter.StartStage, *adapter.Scope) error { return nil }
func (d *localDNS) Reset()                                         {}
func (d *localDNS) Exchange(ctx context.Context, q *mDNS.Msg) (*mDNS.Msg, error) {
	if d.host == nil || len(q.Question) == 0 {
		return nil, errNone
	}
	ask := q.Question[0]
	kind := map[uint16]string{mDNS.TypeA: "ip4", mDNS.TypeAAAA: "ip6"}[ask.Qtype]
	if kind == "" {
		// Android's resolver only knows addresses; an empty answer lets programs go on without the rest.
		return dns.FixedResponse(q.Id, ask, nil, C.DefaultDNSTTL), nil
	}
	type answer struct {
		text string
		err  error
	}
	done := make(chan answer, 1)
	go func() {
		text, err := d.host.Lookup(kind, strings.TrimSuffix(ask.Name, "."))
		done <- answer{text, err}
	}()
	select {
	case a := <-done:
		if a.err != nil {
			return nil, a.err
		}
		var addresses []netip.Addr
		for _, s := range strings.Fields(a.text) {
			if x, err := netip.ParseAddr(s); err == nil {
				addresses = append(addresses, x.Unmap().WithZone(""))
			}
		}
		return dns.FixedResponse(q.Id, ask, addresses, C.DefaultDNSTTL), nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}
func (d *localDNS) ExchangeAsync(ctx context.Context, q *mDNS.Msg, callback func(*mDNS.Msg, error)) {
	go func() { callback(d.Exchange(ctx, q)) }()
}
