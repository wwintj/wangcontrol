package sysinfo

import "testing"

func TestParseOSRelease(t *testing.T) {
	raw := `
NAME="Ubuntu"
VERSION="24.04.1 LTS (Noble Numbat)"
PRETTY_NAME="Ubuntu 24.04.1 LTS"
`
	if got := parseOSRelease(raw); got != "Ubuntu 24.04.1 LTS" {
		t.Fatalf("unexpected pretty name: %q", got)
	}
}

func TestParseCPUModel(t *testing.T) {
	raw := `
processor	: 0
vendor_id	: AuthenticAMD
model name	: AMD EPYC 7551 32-Core Processor
cpu MHz		: 1996.249
`
	if got := parseCPUModel(raw); got != "AMD EPYC 7551 32-Core Processor" {
		t.Fatalf("unexpected cpu model: %q", got)
	}
}

func TestParseMemInfo(t *testing.T) {
	raw := `
MemTotal:        2048000 kB
MemFree:          200000 kB
MemAvailable:    1228800 kB
SwapTotal:       1048576 kB
SwapFree:        1048308 kB
`
	m := parseMemInfo(raw)
	if m.Total != 2048000*1024 {
		t.Fatalf("unexpected MemTotal: %d", m.Total)
	}
	if m.Used != (2048000-1228800)*1024 {
		t.Fatalf("unexpected MemUsed: %d", m.Used)
	}
	if m.SwapUsed != 268*1024 {
		t.Fatalf("unexpected SwapUsed: %d", m.SwapUsed)
	}
}

func TestParseProcStatCPU(t *testing.T) {
	raw := "cpu  1000 50 300 8000 150 0 20 10 0 0\ncpu0 500 25 150 4000 75 0 10 5 0 0\n"
	s, ok := parseProcStatCPU(raw)
	if !ok {
		t.Fatal("expected parseProcStatCPU ok")
	}
	if s.total != 9530 || s.idle != 8150 {
		t.Fatalf("unexpected cpu sample: %+v", s)
	}
}

func TestParseProcNetDev(t *testing.T) {
	raw := `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 12345 100 0 0 0 0 0 0 12345 100 0 0 0 0 0 0
  eth0: 987654321 1000 0 0 0 0 0 0 123456789 900 0 0 0 0 0 0
`
	list := parseProcNetDev(raw)
	if len(list) != 1 || list[0].Name != "eth0" || list[0].RxBytes != 987654321 || list[0].TxBytes != 123456789 {
		t.Fatalf("unexpected net dev list: %+v", list)
	}
}

func TestParseProcPIDStatWithSpacesAndParens(t *testing.T) {
	// Simulate comm containing spaces & parentheses: "(my (weird) proc)"
	raw := "42 (my (weird) proc) S 1 42 42 0 -1 4194304 100 0 0 0 250 50 0 0 20 0 1 0 1000 123456 4096 18446744073709551615"
	ps, ok := parseProcPIDStat(raw)
	if !ok {
		t.Fatal("expected parseProcPIDStat ok")
	}
	if ps.Comm != "my (weird) proc" || ps.CPUTicks != 300 || ps.RSSPages != 4096 {
		t.Fatalf("unexpected proc stat: %+v", ps)
	}
}

func TestParseCPUInfo(t *testing.T) {
	raw := `
processor	: 0
vendor_id	: AuthenticAMD
model name	: AMD EPYC 7551 32-Core Processor
cpu MHz		: 1996.249
cache size	: 512 KB
`
	info := parseCPUInfo(raw)
	if info.Model != "AMD EPYC 7551 32-Core Processor" {
		t.Fatalf("unexpected model: %q", info.Model)
	}
	if info.MHz != 1996.2 {
		t.Fatalf("unexpected MHz: %v", info.MHz)
	}
	if info.Cache != "512 KB" {
		t.Fatalf("unexpected cache: %q", info.Cache)
	}
}

func TestComputeCPUBreakdown(t *testing.T) {
	prev, ok1 := parseProcStatCPU("cpu  1000 100 200 8000 100 10 20 70 0 0\n")
	cur, ok2 := parseProcStatCPU("cpu  1053 100 210 8865 102 10 22 139 0 0\n")
	if !ok1 || !ok2 {
		t.Fatal("expected parseProcStatCPU ok")
	}
	bd := computeCPUBreakdown(prev, cur)
	if bd == nil {
		t.Fatal("expected non-nil breakdown")
	}
	// Delta total = 53 + 0 + 10 + 865 + 2 + 0 + 2 + 69 = 1001
	if bd.User != 5.3 || bd.System != 1.0 || bd.IOWait != 0.2 || bd.SoftIRQ != 0.2 || bd.Steal != 6.9 || bd.Idle != 86.4 {
		t.Fatalf("unexpected breakdown: %+v", bd)
	}
}

func TestParseProcNetDevAllAndVirtualFlag(t *testing.T) {
	raw := `Inter-|   Receive | Transmit
 face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed
    lo: 12345 100 0 0 0 0 0 0 12345 100 0 0 0 0 0 0
  ens3: 987654321 1000 0 0 0 0 0 0 123456789 900 0 0 0 0 0 0
docker0: 500 10 0 0 0 0 0 0 600 10 0 0 0 0 0 0
veth7458f0b: 37000 50 0 0 0 0 0 0 311000 50 0 0 0 0 0 0
`
	all := parseProcNetDevAll(raw)
	if len(all) != 4 {
		t.Fatalf("expected 4 interfaces, got %d", len(all))
	}
	if !isVirtualNIC("lo") || !isVirtualNIC("veth7458f0b") || !isVirtualNIC("br-abc123") {
		t.Fatal("expected lo/veth/br- to be virtual")
	}
	if isVirtualNIC("ens3") || isVirtualNIC("br0") || isVirtualNIC("docker0") || isVirtualNIC("wg0") {
		t.Fatal("expected ens3/br0/docker0/wg0 to be non-virtual")
	}
}

func TestParseProcDiskStatsWholeDiskDedup(t *testing.T) {
	raw := `   8       0 sda 100 0 2000 10 50 0 1000 20 0 0 0
   8       1 sda1 40 0 800 4 20 0 400 8 0 0 0
   8       2 sda2 60 0 1200 6 30 0 600 12 0 0 0
 259       0 nvme0n1 10 0 200 1 5 0 100 1 0 0 0
 259       1 nvme0n1p1 10 0 200 1 5 0 100 1 0 0 0
   7       0 loop0 99 0 9999 0 0 0 0 0 0 0 0
`
	io := parseProcDiskStats(raw)
	if !io.HasData {
		t.Fatal("expected disk IO data")
	}
	// Only sda (2000r/1000w) + nvme0n1 (200r/100w) counted; partitions & loop0 ignored
	if io.ReadBytes != 2200*512 || io.WriteBytes != 1100*512 {
		t.Fatalf("unexpected disk IO bytes: %+v", io)
	}
}

func TestParseProcNetTCP(t *testing.T) {
	raw := `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 12345 1 0000000000000000 100 0 0 10 0
   1: 0100007F:45E2 0100007F:C350 01 00000000:00000000 02:00000000 00000000     0        0 12346 1 0000000000000000 20 4 30 10 -1
   2: 0100007F:45E2 0100007F:C351 01 00000000:00000000 02:00000000 00000000     0        0 12347 1 0000000000000000 20 4 30 10 -1
   3: 0100007F:0050 0100007F:D111 06 00000000:00000000 03:00000000 00000000     0        0 0 3 0000000000000000
   4: 0100007F:0050 0100007F:D112 08 00000000:00000000 00:00000000 00000000     0        0 12348 1 0000000000000000
`
	st := parseProcNetTCP(raw)
	if st.Established != 2 || st.TimeWait != 1 || st.Listen != 1 || st.Other != 1 || st.Total != 5 {
		t.Fatalf("unexpected TCP stats: %+v", st)
	}
}
