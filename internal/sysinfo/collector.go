package sysinfo

import (
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wangcontrol/wangcontrol/pkg/protocol"
)

// sharedCollector is a process-wide singleton so CPU/network/process deltas are tracked smoothly.
var sharedCollector = newCollector()

// Collect returns a fresh snapshot of host hardware, OS, CPU, memory, network, disk, and process stats.
func Collect() (*protocol.SysStats, error) {
	return sharedCollector.Collect()
}

type publicIPCache struct {
	mu       sync.Mutex
	ip       string
	fetched  bool
	fetching bool
}

var pubIP publicIPCache

func getCachedPublicIP() string {
	pubIP.mu.Lock()
	ip := pubIP.ip
	shouldFetch := !pubIP.fetched && !pubIP.fetching
	if shouldFetch {
		pubIP.fetching = true
	}
	pubIP.mu.Unlock()

	if shouldFetch {
		go fetchPublicIPAsync()
	}
	return ip
}

func fetchPublicIPAsync() {
	client := &http.Client{Timeout: 3 * time.Second}
	endpoints := []string{
		"https://api.ipify.org",
		"https://ifconfig.me/ip",
		"https://icanhazip.com",
	}
	var found string
	for _, url := range endpoints {
		req, err := http.NewRequest(http.MethodGet, url, nil)
		if err != nil {
			continue
		}
		req.Header.Set("User-Agent", "curl/8.0")
		resp, err := client.Do(req)
		if err != nil {
			continue
		}
		body, err := io.ReadAll(io.LimitReader(resp.Body, 128))
		_ = resp.Body.Close()
		if err != nil || resp.StatusCode != http.StatusOK {
			continue
		}
		cand := strings.TrimSpace(string(body))
		if len(cand) >= 7 && len(cand) <= 45 && !strings.ContainsAny(cand, " \t\r\n<>") {
			found = cand
			break
		}
	}
	pubIP.mu.Lock()
	if found != "" {
		pubIP.ip = found
	}
	pubIP.fetched = true
	pubIP.fetching = false
	pubIP.mu.Unlock()
}

// --- Pure parsers (unit-tested on all platforms) ---

func parseOSRelease(content string) string {
	var pretty, name, version string
	for _, rawLine := range strings.Split(content, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		eq := strings.IndexByte(line, '=')
		if eq <= 0 {
			continue
		}
		k := strings.TrimSpace(line[:eq])
		v := strings.Trim(strings.TrimSpace(line[eq+1:]), `"'`)
		switch k {
		case "PRETTY_NAME":
			pretty = v
		case "NAME":
			name = v
		case "VERSION":
			version = v
		}
	}
	if pretty != "" {
		return pretty
	}
	if name != "" && version != "" {
		return name + " " + version
	}
	return name
}

type cpuInfoSpec struct {
	Model string
	MHz   float64
	Cache string
}

func parseCPUInfo(content string) cpuInfoSpec {
	var spec cpuInfoSpec
	var hardware string
	for _, rawLine := range strings.Split(content, "\n") {
		colon := strings.IndexByte(rawLine, ':')
		if colon <= 0 {
			continue
		}
		k := strings.ToLower(strings.TrimSpace(rawLine[:colon]))
		v := strings.TrimSpace(rawLine[colon+1:])
		if v == "" {
			continue
		}
		switch k {
		case "model name", "cpu model", "processor":
			// Skip numeric "processor : 0" lines
			if k == "processor" {
				if _, err := strconv.Atoi(v); err == nil {
					continue
				}
			}
			if spec.Model == "" {
				spec.Model = strings.Join(strings.Fields(v), " ")
			}
		case "hardware":
			if hardware == "" {
				hardware = strings.Join(strings.Fields(v), " ")
			}
		case "cpu mhz":
			if spec.MHz == 0 {
				if f, err := strconv.ParseFloat(v, 64); err == nil && f > 0 {
					spec.MHz = float64(int(f*10+0.5)) / 10.0
				}
			}
		case "cache size":
			if spec.Cache == "" {
				spec.Cache = strings.Join(strings.Fields(v), " ")
			}
		}
	}
	if spec.Model == "" && hardware != "" {
		spec.Model = hardware
	}
	return spec
}

func parseCPUModel(content string) string {
	return parseCPUInfo(content).Model
}

type memSnapshot struct {
	Total     uint64
	Available uint64
	Used      uint64
	SwapTotal uint64
	SwapUsed  uint64
}

func parseMemInfo(content string) memSnapshot {
	vals := make(map[string]uint64, 12)
	for _, rawLine := range strings.Split(content, "\n") {
		colon := strings.IndexByte(rawLine, ':')
		if colon <= 0 {
			continue
		}
		k := strings.TrimSpace(rawLine[:colon])
		fields := strings.Fields(rawLine[colon+1:])
		if len(fields) == 0 {
			continue
		}
		n, err := strconv.ParseUint(fields[0], 10, 64)
		if err != nil {
			continue
		}
		// /proc/meminfo reports values in KiB
		vals[k] = n * 1024
	}
	total := vals["MemTotal"]
	avail, hasAvail := vals["MemAvailable"]
	if !hasAvail {
		avail = vals["MemFree"] + vals["Buffers"] + vals["Cached"]
	}
	if avail > total {
		avail = total
	}
	used := uint64(0)
	if total >= avail {
		used = total - avail
	}
	swapTotal := vals["SwapTotal"]
	swapFree := vals["SwapFree"]
	swapUsed := uint64(0)
	if swapTotal >= swapFree {
		swapUsed = swapTotal - swapFree
	}
	return memSnapshot{
		Total:     total,
		Available: avail,
		Used:      used,
		SwapTotal: swapTotal,
		SwapUsed:  swapUsed,
	}
}

type cpuSample struct {
	total    uint64
	idle     uint64 // idle + iowait (used for overall CPU busy %)
	user     uint64
	nice     uint64
	system   uint64
	idleOnly uint64
	iowait   uint64
	irq      uint64
	softirq  uint64
	steal    uint64
}

func parseProcStatCPU(content string) (cpuSample, bool) {
	for _, rawLine := range strings.Split(content, "\n") {
		if !strings.HasPrefix(rawLine, "cpu ") {
			continue
		}
		fields := strings.Fields(rawLine)
		if len(fields) < 5 {
			return cpuSample{}, false
		}
		var nums []uint64
		for _, f := range fields[1:] {
			v, err := strconv.ParseUint(f, 10, 64)
			if err != nil {
				break
			}
			nums = append(nums, v)
		}
		if len(nums) < 4 {
			return cpuSample{}, false
		}
		var total uint64
		for _, v := range nums {
			total += v
		}
		s := cpuSample{
			total:    total,
			user:     nums[0],
			nice:     nums[1],
			system:   nums[2],
			idleOnly: nums[3],
			idle:     nums[3],
		}
		if len(nums) > 4 {
			s.iowait = nums[4]
			s.idle += nums[4]
		}
		if len(nums) > 5 {
			s.irq = nums[5]
		}
		if len(nums) > 6 {
			s.softirq = nums[6]
		}
		if len(nums) > 7 {
			s.steal = nums[7]
		}
		return s, true
	}
	return cpuSample{}, false
}

func computeCPUBreakdown(prev, cur cpuSample) *protocol.SysCPUBreakdown {
	if cur.total <= prev.total {
		return nil
	}
	dt := float64(cur.total - prev.total)
	if dt <= 0 {
		return nil
	}
	pct := func(a, b uint64) float64 {
		if b <= a {
			return 0
		}
		v := float64(b-a) / dt * 100.0
		if v < 0 {
			v = 0
		}
		if v > 100 {
			v = 100
		}
		return float64(int(v*10+0.5)) / 10.0
	}
	return &protocol.SysCPUBreakdown{
		User:    pct(prev.user, cur.user),
		System:  pct(prev.system, cur.system),
		Nice:    pct(prev.nice, cur.nice),
		Idle:    pct(prev.idleOnly, cur.idleOnly),
		IOWait:  pct(prev.iowait, cur.iowait),
		IRQ:     pct(prev.irq, cur.irq),
		SoftIRQ: pct(prev.softirq, cur.softirq),
		Steal:   pct(prev.steal, cur.steal),
	}
}

type netRawCounters struct {
	Name     string
	RxBytes  uint64
	TxBytes  uint64
	Medium   string
	LinkMbps int
}

func isVirtualNIC(name string) bool {
	if name == "lo" {
		return true
	}
	for _, pfx := range []string{"veth", "br-", "virbr", "cali", "flannel", "cni", "kube"} {
		if strings.HasPrefix(name, pfx) {
			return true
		}
	}
	return false
}

func parseProcNetDevFiltered(content string, includeLoopbackAndVeth bool) []netRawCounters {
	var out []netRawCounters
	for _, rawLine := range strings.Split(content, "\n") {
		colon := strings.IndexByte(rawLine, ':')
		if colon <= 0 {
			continue
		}
		name := strings.TrimSpace(rawLine[:colon])
		if name == "" {
			continue
		}
		if !includeLoopbackAndVeth && (name == "lo" || strings.HasPrefix(name, "veth")) {
			continue
		}
		fields := strings.Fields(rawLine[colon+1:])
		if len(fields) < 10 {
			continue
		}
		rx, err1 := strconv.ParseUint(fields[0], 10, 64)
		tx, err2 := strconv.ParseUint(fields[8], 10, 64)
		if err1 != nil || err2 != nil {
			continue
		}
		out = append(out, netRawCounters{Name: name, RxBytes: rx, TxBytes: tx})
	}
	return out
}

func parseProcNetDev(content string) []netRawCounters {
	return parseProcNetDevFiltered(content, false)
}

func parseProcNetDevAll(content string) []netRawCounters {
	return parseProcNetDevFiltered(content, true)
}

type diskIOStat struct {
	ReadBytes  uint64
	WriteBytes uint64
	HasData    bool
}

func isIgnoredBlockDevice(name string) bool {
	for _, pfx := range []string{"loop", "ram", "zram", "sr", "fd", "nbd"} {
		if strings.HasPrefix(name, pfx) {
			return true
		}
	}
	return false
}

// isWholeDiskName identifies primary whole-disk devices (sda, vda, xvda, nvme0n1, mmcblk0)
// while excluding partitions (sda1, vda2, nvme0n1p1, mmcblk0p1) so read/write bytes are never double-counted.
func isWholeDiskName(name string) bool {
	if strings.HasPrefix(name, "nvme") {
		// nvme0n1 -> whole disk; nvme0n1p1 -> partition
		nIdx := strings.IndexByte(name, 'n')
		if nIdx < 0 {
			return false
		}
		rest := name[nIdx+1:]
		return strings.Contains(rest, "n") && !strings.Contains(rest, "p")
	}
	if strings.HasPrefix(name, "mmcblk") {
		rest := strings.TrimPrefix(name, "mmcblk")
		if rest == "" {
			return false
		}
		for i := 0; i < len(rest); i++ {
			if rest[i] < '0' || rest[i] > '9' {
				return false
			}
		}
		return true
	}
	for _, pfx := range []string{"sd", "vd", "xvd", "hd"} {
		if strings.HasPrefix(name, pfx) {
			rest := strings.TrimPrefix(name, pfx)
			if rest == "" {
				return false
			}
			for i := 0; i < len(rest); i++ {
				if rest[i] < 'a' || rest[i] > 'z' {
					return false
				}
			}
			return true
		}
	}
	return false
}

// parseProcDiskStats sums sector reads/writes (512 bytes/sector) across physical whole disks,
// falling back to dm-*/partition rows only when no whole-disk entries exist (e.g. virtualized/LVM-only guests).
func parseProcDiskStats(content string) diskIOStat {
	var whole, fallback diskIOStat
	for _, rawLine := range strings.Split(content, "\n") {
		fields := strings.Fields(rawLine)
		if len(fields) < 10 {
			continue
		}
		name := fields[2]
		if isIgnoredBlockDevice(name) {
			continue
		}
		readSectors, err1 := strconv.ParseUint(fields[5], 10, 64)
		writeSectors, err2 := strconv.ParseUint(fields[9], 10, 64)
		if err1 != nil || err2 != nil {
			continue
		}
		rBytes := readSectors * 512
		wBytes := writeSectors * 512
		if isWholeDiskName(name) {
			whole.ReadBytes += rBytes
			whole.WriteBytes += wBytes
			whole.HasData = true
		} else if strings.HasPrefix(name, "dm-") || strings.HasPrefix(name, "md") ||
			strings.HasPrefix(name, "sd") || strings.HasPrefix(name, "vd") ||
			strings.HasPrefix(name, "xvd") || strings.HasPrefix(name, "nvme") ||
			strings.HasPrefix(name, "mmcblk") {
			fallback.ReadBytes += rBytes
			fallback.WriteBytes += wBytes
			fallback.HasData = true
		}
	}
	if whole.HasData {
		return whole
	}
	return fallback
}

// parseProcNetTCP counts Linux /proc/net/tcp or /proc/net/tcp6 socket states (capped at 50k lines for safety).
func parseProcNetTCP(content string) protocol.SysTCPStats {
	var st protocol.SysTCPStats
	lines := strings.Split(content, "\n")
	limit := len(lines)
	if limit > 50001 {
		limit = 50001
	}
	for i := 1; i < limit; i++ {
		line := strings.TrimSpace(lines[i])
		if line == "" {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 4 {
			continue
		}
		switch strings.ToUpper(fields[3]) {
		case "01":
			st.Established++
			st.Total++
		case "06":
			st.TimeWait++
			st.Total++
		case "0A":
			st.Listen++
			st.Total++
		default:
			if len(fields[3]) == 2 {
				st.Other++
				st.Total++
			}
		}
	}
	return st
}

type procPIDStat struct {
	Comm     string
	CPUTicks uint64
	RSSPages uint64
}

// parseProcPIDStat parses a single /proc/<pid>/stat line, handling process names that contain spaces or parentheses.
func parseProcPIDStat(content string) (procPIDStat, bool) {
	openIdx := strings.IndexByte(content, '(')
	closeIdx := strings.LastIndexByte(content, ')')
	if openIdx < 0 || closeIdx <= openIdx || closeIdx+2 >= len(content) {
		return procPIDStat{}, false
	}
	comm := content[openIdx+1 : closeIdx]
	rest := strings.Fields(content[closeIdx+2:])
	// After "(comm) ":
	// rest[0] = state (field 3)
	// rest[11] = utime (field 14)
	// rest[12] = stime (field 15)
	// rest[21] = rss (field 24)
	if len(rest) < 22 {
		return procPIDStat{}, false
	}
	utime, _ := strconv.ParseUint(rest[11], 10, 64)
	stime, _ := strconv.ParseUint(rest[12], 10, 64)
	rss, _ := strconv.ParseUint(rest[21], 10, 64)
	return procPIDStat{
		Comm:     comm,
		CPUTicks: utime + stime,
		RSSPages: rss,
	}, true
}

func safeHostname() string {
	h, err := os.Hostname()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(h)
}
