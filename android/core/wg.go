package core

import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"hash"
	"net"
	"time"

	"golang.org/x/crypto/blake2s"
	"golang.org/x/crypto/chacha20poly1305"
	"golang.org/x/crypto/curve25519"
)

// WgKeys makes a WireGuard key pair, as JSON: { privateKey, publicKey }.
func WgKeys() (string, error) {
	private := make([]byte, 32)
	if _, err := rand.Read(private); err != nil {
		return "", err
	}
	public, err := curve25519.X25519(private, curve25519.Basepoint)
	if err != nil {
		return "", err
	}
	b, err := json.Marshal(map[string]string{"privateKey": base64.StdEncoding.EncodeToString(private), "publicKey": base64.StdEncoding.EncodeToString(public)})
	return string(b), err
}

func sum(parts ...[]byte) []byte {
	h := blake2s.Sum256(bytes.Join(parts, nil))
	return h[:]
}
func mac(key, data []byte) []byte {
	h := hmac.New(func() hash.Hash { x, _ := blake2s.New256(nil); return x }, key)
	h.Write(data)
	return h.Sum(nil)
}
func kdf(key, input []byte) (a, b []byte) {
	prk := mac(key, input)
	a = mac(prk, []byte{1})
	return a, mac(prk, append(bytes.Clone(a), 2))
}

type wgTarget struct {
	PrivateKey string `json:"privateKey"`
	PeerKey    string `json:"peerKey"`
	Reserved   []int  `json:"reserved"`
	Host       string `json:"host"`
	Port       int    `json:"port"`
	Timeout    int    `json:"timeout"`
}

// initiation is the first packet of a WireGuard handshake; see src/lib/wg.js for the same in JavaScript.
func initiation(private, peer []byte, reserved []int) (packet, index []byte, err error) {
	ephemeral, index := make([]byte, 32), make([]byte, 4)
	rand.Read(ephemeral)
	rand.Read(index)
	public, err := curve25519.X25519(private, curve25519.Basepoint)
	if err != nil {
		return nil, nil, err
	}
	ephemeralPublic, err := curve25519.X25519(ephemeral, curve25519.Basepoint)
	if err != nil {
		return nil, nil, err
	}
	seal := func(key, plain, extra []byte) []byte {
		c, _ := chacha20poly1305.New(key)
		return c.Seal(nil, make([]byte, 12), plain, extra)
	}
	chain := sum([]byte("Noise_IKpsk2_25519_ChaChaPoly_BLAKE2s"))
	h := sum(chain, []byte("WireGuard v1 zx2c4 Jason@zx2c4.com"))
	h = sum(h, peer)
	chain, _ = kdf(chain, ephemeralPublic)
	h = sum(h, ephemeralPublic)
	shared, err := curve25519.X25519(ephemeral, peer)
	if err != nil {
		return nil, nil, err
	}
	chain, key := kdf(chain, shared)
	static := seal(key, public, h)
	h = sum(h, static)
	if shared, err = curve25519.X25519(private, peer); err != nil {
		return nil, nil, err
	}
	_, key = kdf(chain, shared)
	now := time.Now()
	stamp := make([]byte, 12)
	binary.BigEndian.PutUint64(stamp, 0x400000000000000a+uint64(now.Unix()))
	binary.BigEndian.PutUint32(stamp[8:], uint32(now.Nanosecond()))
	packet = bytes.Join([][]byte{{1, 0, 0, 0}, index, ephemeralPublic, static, seal(key, stamp, h)}, nil)
	m, _ := blake2s.New128(sum([]byte("mac1----"), peer))
	m.Write(packet)
	packet = append(m.Sum(packet), make([]byte, 16)...)
	for i := 0; i < len(reserved) && i < 3; i++ {
		packet[1+i] = byte(reserved[i])
	}
	return packet, index, nil
}

// WgPing times a handshake with a WireGuard endpoint, in ms; -1 when it does not answer.
func WgPing(target string) int32 {
	ms := int32(-1)
	onOwnStack(func() error {
		var t wgTarget
		if err := json.Unmarshal([]byte(target), &t); err != nil {
			return err
		}
		private, _ := base64.StdEncoding.DecodeString(t.PrivateKey)
		peer, _ := base64.StdEncoding.DecodeString(t.PeerKey)
		ip := net.ParseIP(t.Host)
		if len(private) != 32 || len(peer) != 32 || ip == nil {
			return errors.New("bad target")
		}
		packet, index, err := initiation(private, peer, t.Reserved)
		if err != nil {
			return err
		}
		conn, err := net.DialUDP("udp", nil, &net.UDPAddr{IP: ip, Port: t.Port})
		if err != nil {
			return err
		}
		defer conn.Close()
		start := time.Now()
		conn.SetDeadline(start.Add(time.Duration(t.Timeout) * time.Millisecond))
		if _, err = conn.Write(packet); err != nil {
			return err
		}
		answer := make([]byte, 256)
		for {
			n, err := conn.Read(answer)
			if err != nil {
				return err
			}
			if n == 92 && answer[0] == 2 && bytes.Equal(answer[8:12], index) {
				ms = max(1, int32(time.Since(start).Milliseconds()))
				return nil
			}
		}
	})
	return ms
}
