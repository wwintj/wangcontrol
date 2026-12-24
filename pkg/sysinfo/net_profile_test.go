package sysinfo

import "testing"

func TestClassifyNetworkProfile(t *testing.T) {
	// 1. Direct public IPv4 VPS / direct broadband
	p1 := ClassifyNetworkProfile([]string{"192.168.1.2", "45.77.10.22"}, nil, "")
	if p1.Kind != "public_v4" || p1.PublicIPv4 != "45.77.10.22" || p1.NeedsRelay {
		t.Fatalf("expected public_v4 without relay, got %+v", p1)
	}

	// 2. Chinese CERNET education network with private IPv4 + native global IPv6
	p2 := ClassifyNetworkProfile([]string{"10.12.34.56"}, []string{"2001:da8:200:1::42"}, "202.112.14.1")
	if p2.Kind != "public_v6" || p2.PublicIPv6 != "2001:da8:200:1::42" || p2.NeedsRelay {
		t.Fatalf("expected public_v6 for CERNET IPv6 host, got %+v", p2)
	}

	// 3. Campus/ISP CGNAT (100.64.0.0/10) without IPv6 -> needs relay
	p3 := ClassifyNetworkProfile([]string{"100.88.12.34"}, nil, "202.112.14.1")
	if p3.Kind != "cgnat" || !p3.NeedsRelay {
		t.Fatalf("expected cgnat requiring relay, got %+v", p3)
	}

	// 4. Standard home/office private NAT without IPv6 -> needs relay
	p4 := ClassifyNetworkProfile([]string{"192.168.8.11"}, nil, "218.71.25.110")
	if p4.Kind != "nat" || !p4.NeedsRelay {
		t.Fatalf("expected nat requiring relay, got %+v", p4)
	}

	// 5. Proxy TUN fake-IP (198.18.0.1) must NOT be misclassified as public IPv4!
	p5 := ClassifyNetworkProfile([]string{"198.18.0.1", "192.168.1.5"}, nil, "218.71.25.110")
	if p5.Kind != "nat" || !p5.NeedsRelay {
		t.Fatalf("fake-IP 198.18.x.x must not be treated as public_v4, got %+v", p5)
	}

	// 6. Offline / LAN only
	p6 := ClassifyNetworkProfile([]string{"192.168.1.5"}, nil, "")
	if p6.Kind != "lan_only" || !p6.NeedsRelay {
		t.Fatalf("expected lan_only, got %+v", p6)
	}
}
