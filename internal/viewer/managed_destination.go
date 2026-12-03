package viewer

import (
	"context"
	"net"
	"net/netip"
	"slices"
	"strings"
	"time"

	"github.com/goliatone/go-cam-stream/data/api"
)

type AddressLookup func(context.Context, string) ([]netip.Addr, error)

func resolveBinding(ctx context.Context, p *ManagementPolicy, lookup AddressLookup, host string, port uint16) (AddressBinding, error) {
	lookupHost := host
	if strings.EqualFold(strings.TrimSuffix(host, "."), "localhost") {
		lookupHost = "127.0.0.1"
	}
	addresses, err := lookupCameraAddresses(ctx, lookup, lookupHost)
	if err != nil {
		return AddressBinding{}, err
	}
	if len(addresses) > maxManagedAddresses {
		return AddressBinding{}, api.ManagementFailure(api.CodeAddressUnavailable)
	}
	for _, addr := range addresses {
		if !p.AllowsAddress(addr) {
			return AddressBinding{}, api.ManagementFailure(api.CodeDestinationDenied)
		}
	}
	return addressBinding(host, port, addresses), nil
}

// Startup YAML is trusted configuration. Observe its possible endpoints for
// identity comparison independently of the policy for new managed cameras.
func resolveStartupBinding(ctx context.Context, lookup AddressLookup, host string, port uint16) (AddressBinding, error) {
	addresses, err := lookupCameraAddresses(ctx, lookup, host)
	if err != nil {
		return AddressBinding{}, err
	}
	addresses = slices.DeleteFunc(addresses, func(addr netip.Addr) bool { return !isCameraAddress(addr) })
	if len(addresses) == 0 {
		return AddressBinding{}, api.ManagementFailure(api.CodeAddressUnavailable)
	}
	return addressBinding(host, port, addresses), nil
}

func lookupCameraAddresses(ctx context.Context, lookup AddressLookup, host string) ([]netip.Addr, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var addresses []netip.Addr
	if literal, err := netip.ParseAddr(host); err == nil {
		addresses = []netip.Addr{literal}
	} else {
		if lookup == nil {
			lookup = func(ctx context.Context, host string) ([]netip.Addr, error) {
				return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
			}
		}
		var err error
		addresses, err = lookup(ctx, host)
		if err != nil {
			return nil, api.ManagementFailure(api.CodeAddressUnavailable)
		}
	}
	if ctx.Err() != nil || len(addresses) == 0 {
		return nil, api.ManagementFailure(api.CodeAddressUnavailable)
	}
	// A host-supplied resolver can reuse its result. Own it before normalizing.
	addresses = slices.Clone(addresses)
	for j, addr := range addresses {
		addresses[j] = addr.Unmap()
	}
	return addresses, nil
}

func addressBinding(host string, port uint16, addresses []netip.Addr) AddressBinding {
	slices.SortFunc(addresses, func(a, b netip.Addr) int {
		if a.Is4() != b.Is4() {
			if a.Is4() {
				return -1
			}
			return 1
		}
		return a.Compare(b)
	})
	addresses = slices.Compact(addresses)
	out := AddressBinding{Host: host, Port: port, Selected: addresses[0].String(), Addresses: []string{}}
	for _, addr := range addresses {
		out.Addresses = append(out.Addresses, addr.String())
	}
	return out
}
