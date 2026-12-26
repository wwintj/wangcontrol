import Foundation
import UIKit
import WebKit
import Network
import Security
import Darwin
import Capacitor

@objc(WangControlNativePlugin)
public class WangControlNativePlugin: CAPPlugin, CAPBridgedPlugin, WKNavigationDelegate {

    public let identifier = "WangControlNativePlugin"
    public let jsName = "WangControlNative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getVersion", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getHostname", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "discoverLAN", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getLanMedium", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "probeLanHost", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "probeDirectHost", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readClipboard", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "writeClipboard", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "dlMkdir", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "dlOpen", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "dlWrite", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "dlClose", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "dlReveal", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "tunnelListen", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "tunnelReady", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "tunnelWrite", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "tunnelCloseStream", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "tunnelStop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openUrl", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "vaultSecretSet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "vaultSecretGet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "vaultSecretDel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "respondWebuiAuth", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearWebuiAuth", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "embeddedWebSync", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "embeddedWebAction", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "kiwivmCall", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "checkUpdate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "installUpdate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "toggleFullscreen", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isFullscreen", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setOrientation", returnType: CAPPluginReturnPromise),
    ]

    private static let defaultGitHubRepo = "wwintj/wangcontrol"
    private static let fallbackVersion = "1.6.48"
    private static let kiwivmAllowedEndpoints: Set<String> = [
        "getServiceInfo",
        "getLiveServiceInfo",
        "start",
        "stop",
        "restart",
        "kill",
        "getAvailableOS",
        "getRawUsageStats",
        "getAuditLog",
        "getRateLimitStatus",
        "getSuspensionDetails",
        "snapshot/list",
        "snapshot/create",
        "snapshot/delete",
        "snapshot/restore",
        "snapshot/toggleSticky",
        "backup/list",
        "backup/copyToSnapshot",
        "ipv6/add",
        "ipv6/delete",
        "migrate/getLocations",
        "basicShell/exec",
        "resetRootPassword",
        "setHostname",
        "setPTR",
    ]

    private let ioQueue = DispatchQueue(label: "com.wangcontrol.ios.io", qos: .userInitiated, attributes: .concurrent)
    private let tunnelWriteQueue = DispatchQueue(label: "com.wangcontrol.ios.tunnel.write", qos: .userInitiated)
    private let stateLock = NSLock()

    // Network monitor
    private let pathMonitor = NWPathMonitor()
    private let pathMonitorQueue = DispatchQueue(label: "com.wangcontrol.ios.netmon", qos: .utility)
    private var currentMedium: String = "unknown"
    private var currentIface: String = ""
    private var currentPortName: String = ""
    private var hasInitialNetPath: Bool = false

    // Streaming download handles
    private final class DownloadHandleEntry {
        let id: Int
        let fileURL: URL
        let handle: FileHandle
        init(id: Int, fileURL: URL, handle: FileHandle) {
            self.id = id
            self.fileURL = fileURL
            self.handle = handle
        }
    }
    private var nextDlId: Int = 1
    private var dlHandles: [Int: DownloadHandleEntry] = [:]

    // Loopback TCP tunnel servers & streams
    private final class TunnelServerEntry {
        let ruleId: String
        let target: String
        let listenFd: Int32
        let localPort: Int
        let proto: String
        let rewriteHost: Bool
        let createdAtMs: Int64
        var stopped: Bool = false
        init(ruleId: String, target: String, listenFd: Int32, localPort: Int, proto: String, rewriteHost: Bool) {
            self.ruleId = ruleId
            self.target = target
            self.listenFd = listenFd
            self.localPort = localPort
            self.proto = proto
            self.rewriteHost = rewriteHost
            self.createdAtMs = Int64(Date().timeIntervalSince1970 * 1000)
        }
    }

    private final class TunnelStreamEntry {
        let streamId: Int
        let ruleId: String
        let fd: Int32
        let rewriteHttp: Bool
        let remoteHost: String
        let target: String
        let localPort: Int
        let readySem = DispatchSemaphore(value: 0)
        var readySignaled = false
        var readyOk = false
        var closed = false
        var resHeadDone: Bool
        var resHeadBuf = Data()
        init(streamId: Int, ruleId: String, fd: Int32, rewriteHttp: Bool, remoteHost: String, target: String, localPort: Int) {
            self.streamId = streamId
            self.ruleId = ruleId
            self.fd = fd
            self.rewriteHttp = rewriteHttp
            self.remoteHost = remoteHost
            self.target = target
            self.localPort = localPort
            self.resHeadDone = !rewriteHttp
        }
    }

    private var nextTunnelStreamId: Int = 1
    private var tunnelServers: [String: TunnelServerEntry] = [:]
    private var tunnelStreams: [Int: TunnelStreamEntry] = [:]

    // Embedded top-level WKWebView overlays for LAN WebUIs
    private final class EmbeddedWebEntry {
        let key: String
        let webView: WKWebView
        var currentHomeUrl: String = ""
        init(key: String, webView: WKWebView) {
            self.key = key
            self.webView = webView
        }
    }
    private var embeddedWebViews: [String: EmbeddedWebEntry] = [:]

    // Pending HTTP Basic/Digest auth challenges from embedded WKWebViews
    private final class PendingWebuiAuth {
        let completion: (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
        let storageKey: String
        let fallbackKey: String
        let attemptKey: String
        var resolved: Bool = false
        init(
            completion: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void,
            storageKey: String,
            fallbackKey: String,
            attemptKey: String
        ) {
            self.completion = completion
            self.storageKey = storageKey
            self.fallbackKey = fallbackKey
            self.attemptKey = attemptKey
        }
    }

    private struct AuthAttemptRecord {
        let atMs: Int64
        let usedSaved: Bool
        let username: String
    }

    private var nextWebuiAuthSeq: Int = 1
    private var pendingWebuiAuths: [String: PendingWebuiAuth] = [:]
    private var recentWebuiAuthAttempts: [String: AuthAttemptRecord] = [:]

    // Dynamic Keychain service namespace follows Bundle ID so self-signing with custom Bundle IDs always works
    private var keychainService: String {
        let bid = Bundle.main.bundleIdentifier ?? "com.wangcontrol.desktop"
        return "\(bid).vault"
    }

    private var appVersionName: String {
        if let v = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String, !v.isEmpty {
            return v
        }
        return Self.fallbackVersion
    }

    // MARK: - Lifecycle

    public override func load() {
        super.load()
        startNetworkMonitor()
    }

    deinit {
        pathMonitor.cancel()
        cleanupAllResources()
    }

    private func cleanupAllResources() {
        stateLock.lock()
        let servers = Array(tunnelServers.values)
        tunnelServers.removeAll()
        let streams = Array(tunnelStreams.values)
        tunnelStreams.removeAll()
        let handles = Array(dlHandles.values)
        dlHandles.removeAll()
        let pendingAuths = Array(pendingWebuiAuths.values)
        pendingWebuiAuths.removeAll()
        stateLock.unlock()

        for s in servers {
            s.stopped = true
            Darwin.shutdown(s.listenFd, SHUT_RDWR)
            Darwin.close(s.listenFd)
        }
        for st in streams {
            st.closed = true
            if !st.readySignaled {
                st.readySignaled = true
                st.readySem.signal()
            }
            Darwin.shutdown(st.fd, SHUT_RDWR)
            Darwin.close(st.fd)
        }
        for h in handles {
            try? h.handle.close()
        }
        for auth in pendingAuths where !auth.resolved {
            auth.resolved = true
            auth.completion(.cancelAuthenticationChallenge, nil)
        }
    }

    private func startNetworkMonitor() {
        pathMonitor.pathUpdateHandler = { [weak self] path in
            guard let self = self else { return }
            var medium = "unknown"
            var portName = ""
            var iface = ""

            if path.usesInterfaceType(.wiredEthernet) {
                medium = "ethernet"
                portName = "Ethernet"
            } else if path.usesInterfaceType(.wifi) {
                medium = "wifi"
                portName = "Wi-Fi"
            } else if path.usesInterfaceType(.cellular) {
                medium = "unknown"
                portName = "Cellular"
            }
            if let firstIf = path.availableInterfaces.first(where: {
                (medium == "ethernet" && $0.type == .wiredEthernet) ||
                (medium == "wifi" && $0.type == .wifi) ||
                $0.type == .cellular
            }) ?? path.availableInterfaces.first {
                iface = firstIf.name
            }

            self.stateLock.lock()
            let wasInit = self.hasInitialNetPath
            let changed = self.currentMedium != medium || self.currentIface != iface
            self.currentMedium = medium
            self.currentIface = iface
            self.currentPortName = portName.isEmpty ? iface : portName
            self.hasInitialNetPath = true
            self.stateLock.unlock()

            if wasInit && changed {
                self.notifyListeners("networkChanged", data: [:])
            }
        }
        pathMonitor.start(queue: pathMonitorQueue)
    }

    private func currentLanMediumDict() -> [String: Any] {
        stateLock.lock()
        let medium = currentMedium
        let iface = currentIface
        let portName = currentPortName
        stateLock.unlock()
        return [
            "medium": medium,
            "iface": iface,
            "portName": portName,
        ]
    }

    // MARK: - Basic Info

    @objc func getVersion(_ call: CAPPluginCall) {
        call.resolve(["version": appVersionName])
    }

    @objc func getHostname(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let name = UIDevice.current.name.trimmingCharacters(in: .whitespacesAndNewlines)
            let fallback = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
            call.resolve(["hostname": name.isEmpty ? fallback : name])
        }
    }

    // MARK: - LAN Discovery & Direct Host Probing

    private struct LocalSubnet {
        let ip: String
        let prefix3: String
        let broadcast: String
    }

    private static func isPrivateIPv4(_ ip: String) -> Bool {
        let parts = ip.split(separator: ".").compactMap { Int($0) }
        guard parts.count == 4 else { return false }
        let a = parts[0], b = parts[1]
        if a == 10 { return true }
        if a == 172 && b >= 16 && b <= 31 { return true }
        if a == 192 && b == 168 { return true }
        return false
    }

    private static func clampPort(_ port: Int?) -> Int {
        guard let p = port, p > 0, p <= 65535 else { return 17890 }
        return p
    }

    private func getRealLANSubnets() -> [LocalSubnet] {
        var result: [LocalSubnet] = []
        var seenPrefix = Set<String>()
        var ifaddrPtr: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifaddrPtr) == 0, let first = ifaddrPtr else { return result }
        defer { freeifaddrs(ifaddrPtr) }

        var cursor: UnsafeMutablePointer<ifaddrs>? = first
        while let ptr = cursor {
            defer { cursor = ptr.pointee.ifa_next }
            let flags = Int32(ptr.pointee.ifa_flags)
            guard (flags & IFF_UP) != 0, (flags & IFF_LOOPBACK) == 0 else { continue }
            guard let addr = ptr.pointee.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET) else { continue }

            let name = String(cString: ptr.pointee.ifa_name).lowercased()
            // Skip cellular (pdp_ip*), VPN/tunnel (utun*, ipsec*, lo*), AWDL/llw Apple peer interfaces
            if name.hasPrefix("pdp_ip") || name.hasPrefix("utun") || name.hasPrefix("ipsec")
                || name.hasPrefix("awdl") || name.hasPrefix("llw") || name.hasPrefix("lo") {
                continue
            }

            var sin = addr.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee }
            var hostBuf = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
            guard inet_ntop(AF_INET, &sin.sin_addr, &hostBuf, socklen_t(INET_ADDRSTRLEN)) != nil else { continue }
            let ipStr = String(cString: hostBuf)
            guard Self.isPrivateIPv4(ipStr) else { continue }

            let comps = ipStr.split(separator: ".")
            guard comps.count == 4 else { continue }
            let prefix3 = "\(comps[0]).\(comps[1]).\(comps[2])"
            guard seenPrefix.insert(prefix3).inserted else { continue }

            var broadcastStr = "\(prefix3).255"
            if (flags & IFF_BROADCAST) != 0, let dst = ptr.pointee.ifa_dstaddr, dst.pointee.sa_family == UInt8(AF_INET) {
                var bsin = dst.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee }
                var bBuf = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
                if inet_ntop(AF_INET, &bsin.sin_addr, &bBuf, socklen_t(INET_ADDRSTRLEN)) != nil {
                    let candidate = String(cString: bBuf)
                    if !candidate.isEmpty && candidate != "0.0.0.0" {
                        broadcastStr = candidate
                    }
                }
            }
            result.append(LocalSubnet(ip: ipStr, prefix3: prefix3, broadcast: broadcastStr))
        }
        return result
    }

    private func probeAgentHttp(ip: String, port: Int, timeoutMs: Int) -> [String: Any]? {
        let urlHost = ip.contains(":") ? "[\(ip)]" : ip
        guard let url = URL(string: "http://\(urlHost):\(port)/health") else { return nil }
        let sec = max(0.3, Double(timeoutMs) / 1000.0)
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: sec)
        req.httpMethod = "GET"

        let sem = DispatchSemaphore(value: 0)
        var foundDev: [String: Any]?

        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = sec
        cfg.timeoutIntervalForResource = sec
        cfg.waitsForConnectivity = false
        let session = URLSession(configuration: cfg)
        defer { session.invalidateAndCancel() }

        let task = session.dataTask(with: req) { data, resp, _ in
            defer { sem.signal() }
            guard let httpResp = resp as? HTTPURLResponse,
                  (200..<300).contains(httpResp.statusCode),
                  let data = data, data.count <= 256 * 1024,
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let id = obj["id"] as? String, !id.isEmpty else {
                return
            }
            var dev = obj
            var nextIps: [String] = [ip]
            if let existing = obj["lan_ips"] as? [String] {
                for s in existing where !s.isEmpty && s != ip {
                    nextIps.append(s)
                }
            }
            dev["lan_ips"] = nextIps
            dev["online"] = true
            foundDev = dev
        }
        task.resume()
        _ = sem.wait(timeout: .now() + .milliseconds(timeoutMs + 150))
        return foundDev
    }

    private final class ThreadSafeDeviceMap {
        private let lock = NSLock()
        private var map: [String: [String: Any]] = [:]
        func set(_ id: String, _ dev: [String: Any]) {
            lock.lock()
            map[id] = dev
            lock.unlock()
        }
        func allValues() -> [[String: Any]] {
            lock.lock()
            let vals = Array(map.values)
            lock.unlock()
            return vals
        }
    }

    private func udpBroadcastDiscover(subnets: [LocalSubnet], found: ThreadSafeDeviceMap, timeoutMs: Int) {
        let fd = Darwin.socket(AF_INET, SOCK_DGRAM, 0)
        guard fd >= 0 else { return }
        defer { Darwin.close(fd) }

        var one: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_BROADCAST, &one, socklen_t(MemoryLayout<Int32>.size))
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
        var tv = timeval(tv_sec: 0, tv_usec: 250_000)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))

        var targets = Set<String>(["255.255.255.255"])
        for s in subnets {
            targets.insert(s.broadcast)
        }
        let payloads: [Data] = [
            Data("WANGCONTROL_DISCOVER".utf8),
            Data("TIMCONTROL_DISCOVER".utf8),
        ]

        func sendBeacons() {
            for target in targets {
                var dst = sockaddr_in()
                dst.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
                dst.sin_family = sa_family_t(AF_INET)
                dst.sin_port = UInt16(17891).bigEndian
                guard inet_pton(AF_INET, target, &dst.sin_addr) == 1 else { continue }
                for payload in payloads {
                    payload.withUnsafeBytes { rawBuf in
                        guard let base = rawBuf.baseAddress else { return }
                        withUnsafePointer(to: &dst) { dstPtr in
                            dstPtr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                                _ = Darwin.sendto(fd, base, payload.count, 0, saPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
                            }
                        }
                    }
                }
            }
        }

        let start = Date()
        sendBeacons()
        var sentSecond = false
        var buf = [UInt8](repeating: 0, count: 8192)
        let deadlineSec = Double(timeoutMs) / 1000.0

        while Date().timeIntervalSince(start) < deadlineSec {
            if !sentSecond && Date().timeIntervalSince(start) >= 0.35 {
                sentSecond = true
                sendBeacons()
            }
            var fromAddr = sockaddr_in()
            var fromLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            let n: Int = withUnsafeMutablePointer(to: &fromAddr) { addrPtr in
                addrPtr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                    Darwin.recvfrom(fd, &buf, buf.count, 0, saPtr, &fromLen)
                }
            }
            if n <= 0 { continue }
            let data = Data(buf[0..<n])
            guard var dev = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                  let id = dev["id"] as? String, !id.isEmpty else { continue }

            var ipBuf = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
            if inet_ntop(AF_INET, &fromAddr.sin_addr, &ipBuf, socklen_t(INET_ADDRSTRLEN)) != nil {
                let fromIp = String(cString: ipBuf)
                if !fromIp.isEmpty {
                    var nextIps: [String] = [fromIp]
                    if let existing = dev["lan_ips"] as? [String] {
                        for s in existing where !s.isEmpty && s != fromIp {
                            nextIps.append(s)
                        }
                    }
                    dev["lan_ips"] = nextIps
                }
            }
            dev["online"] = true
            found.set(id, dev)
        }
    }

    @objc func discoverLAN(_ call: CAPPluginCall) {
        let knownRaw = call.getArray("knownTargets") ?? []
        var knownTargets: [(String, Int)] = []
        var seenKnown = Set<String>()
        for item in knownRaw {
            guard let dict = item as? [String: Any],
                  let rawIp = dict["ip"] as? String else { continue }
            let ip = rawIp.trimmingCharacters(in: .whitespacesAndNewlines)
            let port = Self.clampPort(dict["port"] as? Int)
            if !ip.isEmpty && Self.isPrivateIPv4(ip) && seenKnown.insert("\(ip):\(port)").inserted {
                knownTargets.append((ip, port))
            }
        }

        ioQueue.async { [weak self] in
            guard let self = self else { return }
            let subnets = self.getRealLANSubnets()
            let found = ThreadSafeDeviceMap()
            let phaseGroup = DispatchGroup()

            // Phase 1: UDP broadcast discovery
            phaseGroup.enter()
            self.ioQueue.async {
                self.udpBroadcastDiscover(subnets: subnets, found: found, timeoutMs: 1300)
                phaseGroup.leave()
            }

            // Phase 2: Known relay-reported LAN IPs
            phaseGroup.enter()
            self.ioQueue.async {
                let g = DispatchGroup()
                let sem = DispatchSemaphore(value: 16)
                for (ip, port) in knownTargets {
                    g.enter()
                    self.ioQueue.async {
                        sem.wait()
                        defer {
                            sem.signal()
                            g.leave()
                        }
                        if let dev = self.probeAgentHttp(ip: ip, port: port, timeoutMs: 750),
                           let id = dev["id"] as? String {
                            found.set(id, dev)
                        }
                    }
                }
                _ = g.wait(timeout: .now() + .milliseconds(2000))
                phaseGroup.leave()
            }

            // Phase 3: Parallel /24 sweep (up to 2 subnets)
            phaseGroup.enter()
            self.ioQueue.async {
                var targets: [String] = []
                for s in subnets.prefix(2) {
                    for h in 1...254 {
                        targets.append("\(s.prefix3).\(h)")
                    }
                }
                if !targets.isEmpty {
                    let g = DispatchGroup()
                    let sem = DispatchSemaphore(value: 36)
                    let deadline = Date().addingTimeInterval(3.0)
                    for ip in targets {
                        if Date() >= deadline { break }
                        g.enter()
                        self.ioQueue.async {
                            sem.wait()
                            defer {
                                sem.signal()
                                g.leave()
                            }
                            if Date() >= deadline { return }
                            if let dev = self.probeAgentHttp(ip: ip, port: 17890, timeoutMs: 420),
                               let id = dev["id"] as? String {
                                found.set(id, dev)
                            }
                        }
                    }
                    _ = g.wait(timeout: .now() + .milliseconds(3200))
                }
                phaseGroup.leave()
            }

            _ = phaseGroup.wait(timeout: .now() + .milliseconds(4000))

            let devices = found.allValues()
            let subnetStrings = subnets.map { "\($0.prefix3).0/24" }

            call.resolve([
                "devices": devices,
                "subnets": subnetStrings,
            ])
        }
    }

    @objc func getLanMedium(_ call: CAPPluginCall) {
        call.resolve(currentLanMediumDict())
    }

    private func measureTcpRtt(host: String, port: Int, timeoutMs: Int) -> Double? {
        guard let nwPort = NWEndpoint.Port(rawValue: UInt16(port)) else { return nil }
        let conn = NWConnection(host: NWEndpoint.Host(host), port: nwPort, using: .tcp)
        let sem = DispatchSemaphore(value: 0)
        let lock = NSLock()
        var settled = false
        var measuredMs: Double?
        let t0 = DispatchTime.now().uptimeNanoseconds

        conn.stateUpdateHandler = { state in
            switch state {
            case .ready:
                let elapsed = Double(DispatchTime.now().uptimeNanoseconds - t0) / 1_000_000.0
                lock.lock()
                if !settled {
                    settled = true
                    measuredMs = elapsed
                    sem.signal()
                }
                lock.unlock()
                conn.cancel()
            case .failed, .cancelled:
                lock.lock()
                if !settled {
                    settled = true
                    sem.signal()
                }
                lock.unlock()
            default:
                break
            }
        }
        conn.start(queue: ioQueue)
        _ = sem.wait(timeout: .now() + .milliseconds(timeoutMs))
        lock.lock()
        let out = measuredMs
        if !settled {
            settled = true
        }
        lock.unlock()
        conn.cancel()
        return out
    }

    @objc func probeLanHost(_ call: CAPPluginCall) {
        let ip = (call.getString("ip") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let port = Self.clampPort(call.getInt("port"))
        let timeoutMs = max(400, min(5000, call.getInt("timeoutMs") ?? 1800))

        ioQueue.async { [weak self] in
            guard let self = self else { return }
            let med = self.currentLanMediumDict()
            var ret: [String: Any] = [
                "localMedium": med["medium"] ?? "unknown",
                "localIface": med["iface"] ?? "",
                "localPortName": med["portName"] ?? "",
            ]
            guard !ip.isEmpty else {
                ret["reachable"] = false
                ret["rttMs"] = NSNull()
                ret["exactMs"] = NSNull()
                call.resolve(ret)
                return
            }

            guard let rawMs = self.measureTcpRtt(host: ip, port: port, timeoutMs: timeoutMs) else {
                ret["reachable"] = false
                ret["rttMs"] = NSNull()
                ret["exactMs"] = NSNull()
                call.resolve(ret)
                return
            }

            ret["reachable"] = true
            ret["rttMs"] = max(1, Int(rawMs.rounded()))
            ret["exactMs"] = (rawMs * 10.0).rounded() / 10.0

            if let health = self.probeAgentHttp(ip: ip, port: port, timeoutMs: timeoutMs),
               let tel = health["telemetry"] {
                ret["telemetry"] = tel
            }
            call.resolve(ret)
        }
    }

    @objc func probeDirectHost(_ call: CAPPluginCall) {
        let rawHost = (call.getString("host") ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        let port = Self.clampPort(call.getInt("port"))
        let timeoutMs = max(500, min(6000, call.getInt("timeoutMs") ?? 2500))

        guard !rawHost.isEmpty else {
            call.resolve(["reachable": false, "rttMs": NSNull(), "error": "请输入 IP 或域名"])
            return
        }

        let urlHost = rawHost.contains(":") ? "[\(rawHost)]" : rawHost
        guard let url = URL(string: "http://\(urlHost):\(port)/health") else {
            call.resolve(["reachable": false, "rttMs": NSNull(), "error": "地址格式无效"])
            return
        }

        ioQueue.async {
            let sec = Double(timeoutMs) / 1000.0
            let cfg = URLSessionConfiguration.ephemeral
            cfg.timeoutIntervalForRequest = sec
            cfg.timeoutIntervalForResource = sec
            cfg.waitsForConnectivity = false
            let session = URLSession(configuration: cfg)
            var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: sec)
            req.httpMethod = "GET"

            let t0 = DispatchTime.now().uptimeNanoseconds
            let task = session.dataTask(with: req) { data, resp, error in
                defer { session.invalidateAndCancel() }
                let elapsedMs = max(1, Int((Double(DispatchTime.now().uptimeNanoseconds - t0) / 1_000_000.0).rounded()))
                if let error = error {
                    let nsErr = error as NSError
                    let msg = nsErr.code == NSURLErrorTimedOut ? "连接超时" : error.localizedDescription
                    call.resolve(["reachable": false, "rttMs": NSNull(), "error": msg])
                    return
                }
                guard let httpResp = resp as? HTTPURLResponse else {
                    call.resolve(["reachable": false, "rttMs": NSNull(), "error": "无有效响应"])
                    return
                }
                guard (200..<300).contains(httpResp.statusCode) else {
                    call.resolve(["reachable": false, "rttMs": elapsedMs, "error": "HTTP \(httpResp.statusCode)"])
                    return
                }
                var ret: [String: Any] = [
                    "reachable": true,
                    "rttMs": elapsedMs,
                    "lanPort": port,
                ]
                if let data = data,
                   let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                    if let name = obj["name"] as? String { ret["deviceName"] = name }
                    if let os = obj["os"] as? String { ret["os"] = os }
                    if let arch = obj["arch"] as? String { ret["arch"] = arch }
                    if let ver = obj["version"] as? String { ret["version"] = ver }
                    if let np = obj["net_profile"] as? String { ret["netProfile"] = np }
                    if let lp = obj["lan_port"] as? Int { ret["lanPort"] = lp }
                }
                call.resolve(ret)
            }
            task.resume()
        }
    }

    // MARK: - Clipboard

    @objc func readClipboard(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let pb = UIPasteboard.general
            var ret: [String: Any] = ["text": pb.string ?? ""]
            if (pb.string ?? "").isEmpty, let img = pb.image, let png = img.pngData(), png.count <= 10 * 1024 * 1024 {
                ret["image_base64"] = png.base64EncodedString()
                ret["image_mime"] = "image/png"
            }
            call.resolve(ret)
        }
    }

    @objc func writeClipboard(_ call: CAPPluginCall) {
        let text = call.getString("text")
        let imgB64 = call.getString("image_base64")
        DispatchQueue.main.async {
            if let b64 = imgB64, !b64.isEmpty, let data = Data(base64Encoded: b64), let img = UIImage(data: data) {
                UIPasteboard.general.image = img
            } else if let text = text {
                UIPasteboard.general.string = text
            }
            call.resolve()
        }
    }

    // MARK: - Streaming File Downloads (App Documents/WangControl -> Visible in iOS Files App)

    private func downloadsBaseDir() throws -> URL {
        guard let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
            throw NSError(domain: "WangControl", code: 1, userInfo: [NSLocalizedDescriptionKey: "无法访问文档目录"])
        }
        let dir = docs.appendingPathComponent("WangControl", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private static func sanitizeFileName(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleaned = trimmed.replacingOccurrences(of: "[\\\\/:*?\"<>|]", with: "_", options: .regularExpression)
        if cleaned.isEmpty || cleaned == "." || cleaned == ".." {
            return "download_\(Int(Date().timeIntervalSince1970))"
        }
        return cleaned
    }

    private static func sanitizeSubPath(_ raw: String) -> [String] {
        return raw.replacingOccurrences(of: "\\", with: "/")
            .split(separator: "/")
            .map { sanitizeFileName(String($0)) }
            .filter { !$0.isEmpty && $0 != "." && $0 != ".." }
    }

    @objc func dlMkdir(_ call: CAPPluginCall) {
        let rawDir = call.getString("dirPath") ?? ""
        do {
            var dir = try downloadsBaseDir()
            let parts = Self.sanitizeSubPath(rawDir)
            for p in parts where p.lowercased() != "wangcontrol" || parts.count > 1 {
                dir = dir.appendingPathComponent(p, isDirectory: true)
            }
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            call.resolve(["ok": true])
        } catch {
            call.resolve(["ok": false, "error": error.localizedDescription])
        }
    }

    @objc func dlOpen(_ call: CAPPluginCall) {
        let rawName = call.getString("fileName") ?? "download"
        let rawSub = call.getString("subDir") ?? ""
        let safeName = Self.sanitizeFileName(rawName)

        do {
            var dir = try downloadsBaseDir()
            var parts = Self.sanitizeSubPath(rawSub)
            if parts.first?.lowercased() == "wangcontrol" {
                parts.removeFirst()
            }
            for p in parts {
                dir = dir.appendingPathComponent(p, isDirectory: true)
            }
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)

            var fileURL = dir.appendingPathComponent(safeName)
            let fm = FileManager.default
            if fm.fileExists(atPath: fileURL.path) {
                let ext = fileURL.pathExtension
                let stem = fileURL.deletingPathExtension().lastPathComponent
                for idx in 1...999 {
                    let candidateName = ext.isEmpty ? "\(stem) (\(idx))" : "\(stem) (\(idx)).\(ext)"
                    let candidate = dir.appendingPathComponent(candidateName)
                    if !fm.fileExists(atPath: candidate.path) {
                        fileURL = candidate
                        break
                    }
                }
            }
            fm.createFile(atPath: fileURL.path, contents: nil)
            let handle = try FileHandle(forWritingTo: fileURL)

            stateLock.lock()
            let id = nextDlId
            nextDlId += 1
            dlHandles[id] = DownloadHandleEntry(id: id, fileURL: fileURL, handle: handle)
            stateLock.unlock()

            call.resolve([
                "ok": true,
                "id": id,
                "path": fileURL.path,
            ])
        } catch {
            call.resolve(["ok": false, "error": error.localizedDescription])
        }
    }

    @objc func dlWrite(_ call: CAPPluginCall) {
        let id = call.getInt("id") ?? -1
        let b64 = call.getString("dataBase64") ?? ""
        stateLock.lock()
        let entry = dlHandles[id]
        stateLock.unlock()
        guard let entry = entry else {
            call.resolve(["ok": false, "error": "无效的下载文件句柄"])
            return
        }
        guard let data = Data(base64Encoded: b64) else {
            call.resolve(["ok": false, "error": "数据解码失败"])
            return
        }
        do {
            try entry.handle.write(contentsOf: data)
            call.resolve(["ok": true])
        } catch {
            call.resolve(["ok": false, "error": error.localizedDescription])
        }
    }

    @objc func dlClose(_ call: CAPPluginCall) {
        let id = call.getInt("id") ?? -1
        let abort = call.getBool("abort") ?? false
        stateLock.lock()
        let entry = dlHandles.removeValue(forKey: id)
        stateLock.unlock()
        if let entry = entry {
            try? entry.handle.close()
            if abort {
                try? FileManager.default.removeItem(at: entry.fileURL)
            }
        }
        call.resolve(["ok": true])
    }

    @objc func dlReveal(_ call: CAPPluginCall) {
        let rawPath = (call.getString("targetPath") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        DispatchQueue.main.async { [weak self] in
            guard let self = self, let vc = self.bridge?.viewController else {
                call.resolve()
                return
            }
            let targetURL: URL
            if !rawPath.isEmpty && FileManager.default.fileExists(atPath: rawPath) {
                targetURL = URL(fileURLWithPath: rawPath)
            } else if let base = try? self.downloadsBaseDir() {
                targetURL = base
            } else {
                call.resolve()
                return
            }
            let activity = UIActivityViewController(activityItems: [targetURL], applicationActivities: nil)
            if let pop = activity.popoverPresentationController {
                pop.sourceView = vc.view
                pop.sourceRect = CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.midY, width: 1, height: 1)
                pop.permittedArrowDirections = []
            }
            vc.present(activity, animated: true)
            call.resolve()
        }
    }

    // MARK: - Local Loopback TCP Tunnels (127.0.0.1) + HTTP/1.1 Host Rewriting

    private static func formatRemoteHostHeader(_ target: String, proto: String) -> String {
        let clean = target.trimmingCharacters(in: .whitespacesAndNewlines)
        let colonCount = clean.filter { $0 == ":" }.count
        if proto.lowercased() == "http" && clean.hasSuffix(":80") && colonCount == 1 {
            return String(clean.dropLast(3))
        }
        if proto.lowercased() == "https" && clean.hasSuffix(":443") && colonCount == 1 {
            return String(clean.dropLast(4))
        }
        return clean
    }

    private static let crlfCrlf = Data([0x0D, 0x0A, 0x0D, 0x0A])

    private static func rewriteHttp1Request(_ raw: Data, remoteHost: String, localPort: Int) -> Data {
        guard let sepRange = raw.range(of: crlfCrlf),
              let headStr = String(data: raw.subdata(in: 0..<sepRange.lowerBound), encoding: .isoLatin1) else {
            return raw
        }
        let lines = headStr.components(separatedBy: "\r\n")
        guard let firstLine = lines.first,
              firstLine.range(of: "^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\\s+\\S+\\s+HTTP/1\\.[01]$",
                              options: [.regularExpression, .caseInsensitive]) != nil else {
            return raw
        }

        let loPattern = "^https?://127\\.0\\.0\\.1:\(localPort)(?=[/?#]|$)"
        var isUpgrade = false
        var hasHost = false
        var hasConn = false
        var out: [String] = [firstLine]

        for line in lines.dropFirst() {
            guard let colonIdx = line.firstIndex(of: ":") else {
                out.append(line)
                continue
            }
            let name = line[..<colonIdx].trimmingCharacters(in: .whitespaces).lowercased()
            let val = line[line.index(after: colonIdx)...].trimmingCharacters(in: .whitespaces)
            if name == "upgrade" {
                isUpgrade = true
                out.append(line)
            } else if name == "host" {
                out.append("Host: \(remoteHost)")
                hasHost = true
            } else if name == "origin" {
                let replaced = val.replacingOccurrences(of: loPattern, with: "http://\(remoteHost)", options: [.regularExpression, .caseInsensitive])
                out.append("Origin: \(replaced)")
            } else if name == "referer" {
                let replaced = val.replacingOccurrences(of: loPattern, with: "http://\(remoteHost)", options: [.regularExpression, .caseInsensitive])
                out.append("Referer: \(replaced)")
            } else if name == "connection" {
                hasConn = true
                out.append(line)
            } else {
                out.append(line)
            }
        }
        if !hasHost {
            out.insert("Host: \(remoteHost)", at: 1)
        }
        if !isUpgrade {
            if hasConn {
                for i in 1..<out.count {
                    if let colonIdx = out[i].firstIndex(of: ":"),
                       out[i][..<colonIdx].trimmingCharacters(in: .whitespaces).lowercased() == "connection" {
                        out[i] = "Connection: close"
                    }
                }
            } else {
                out.append("Connection: close")
            }
        }
        let rebuilt = out.joined(separator: "\r\n") + "\r\n\r\n"
        guard var combined = rebuilt.data(using: .isoLatin1) else { return raw }
        if sepRange.upperBound < raw.count {
            combined.append(raw.subdata(in: sepRange.upperBound..<raw.count))
        }
        return combined
    }

    private static func rewriteHttp1Response(_ raw: Data, remoteHost: String, target: String, localPort: Int) -> Data {
        guard let sepRange = raw.range(of: crlfCrlf),
              let headStr = String(data: raw.subdata(in: 0..<sepRange.lowerBound), encoding: .isoLatin1) else {
            return raw
        }
        var lines = headStr.components(separatedBy: "\r\n")
        guard let firstLine = lines.first,
              firstLine.range(of: "^HTTP/1\\.[01]\\s+\\d{3}", options: [.regularExpression, .caseInsensitive]) != nil else {
            return raw
        }
        let p1 = NSRegularExpression.escapedPattern(for: remoteHost)
        let p2 = (!target.isEmpty && target != remoteHost) ? "|" + NSRegularExpression.escapedPattern(for: target) : ""
        let remPattern = "^https?://(?:\(p1)\(p2))(?=[/?#]|$)"
        var changed = false
        for i in 1..<lines.count {
            guard let colonIdx = lines[i].firstIndex(of: ":") else { continue }
            let name = lines[i][..<colonIdx].trimmingCharacters(in: .whitespaces).lowercased()
            if name == "location" {
                let val = lines[i][lines[i].index(after: colonIdx)...].trimmingCharacters(in: .whitespaces)
                let nextVal = val.replacingOccurrences(of: remPattern, with: "http://127.0.0.1:\(localPort)", options: [.regularExpression, .caseInsensitive])
                if nextVal != val {
                    lines[i] = "Location: \(nextVal)"
                    changed = true
                }
            }
        }
        guard changed else { return raw }
        let rebuilt = lines.joined(separator: "\r\n") + "\r\n\r\n"
        guard var combined = rebuilt.data(using: .isoLatin1) else { return raw }
        if sepRange.upperBound < raw.count {
            combined.append(raw.subdata(in: sepRange.upperBound..<raw.count))
        }
        return combined
    }

    private func stopTunnelRuleInternal(_ ruleId: String) {
        stateLock.lock()
        let srv = tunnelServers.removeValue(forKey: ruleId)
        let matchingStreams = tunnelStreams.values.filter { $0.ruleId == ruleId }
        for st in matchingStreams {
            tunnelStreams.removeValue(forKey: st.streamId)
        }
        stateLock.unlock()

        if let srv = srv {
            srv.stopped = true
            Darwin.shutdown(srv.listenFd, SHUT_RDWR)
            Darwin.close(srv.listenFd)
        }
        for st in matchingStreams {
            st.closed = true
            if !st.readySignaled {
                st.readySignaled = true
                st.readySem.signal()
            }
            Darwin.shutdown(st.fd, SHUT_RDWR)
            Darwin.close(st.fd)
        }
    }

    private func bindLoopbackSocket(preferredPort: Int) -> (Int32, Int)? {
        func tryBind(_ port: Int) -> (Int32, Int)? {
            let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
            guard fd >= 0 else { return nil }
            var one: Int32 = 1
            setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, socklen_t(MemoryLayout<Int32>.size))
            setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))

            var addr = sockaddr_in()
            addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_port = UInt16(port).bigEndian
            addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))

            let bindRes: Int32 = withUnsafePointer(to: &addr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                    Darwin.bind(fd, saPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
            guard bindRes == 0, Darwin.listen(fd, 50) == 0 else {
                Darwin.close(fd)
                return nil
            }

            var boundAddr = sockaddr_in()
            var boundLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            let nameRes: Int32 = withUnsafeMutablePointer(to: &boundAddr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                    Darwin.getsockname(fd, saPtr, &boundLen)
                }
            }
            guard nameRes == 0 else {
                Darwin.close(fd)
                return nil
            }
            let actualPort = Int(UInt16(bigEndian: boundAddr.sin_port))
            return (fd, actualPort)
        }

        if preferredPort >= 1024 && preferredPort <= 65535 {
            if let bound = tryBind(preferredPort) {
                return bound
            }
        }
        return tryBind(0)
    }

    @objc func tunnelListen(_ call: CAPPluginCall) {
        let ruleId = (call.getString("ruleId") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let target = (call.getString("target") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let pref = call.getInt("preferredLocalPort") ?? 0
        let rawProto = (call.getString("proto") ?? "http").lowercased()
        let proto = rawProto == "https" ? "https" : (rawProto == "tcp" ? "tcp" : "http")
        let rewriteHost = (call.getBool("rewriteHost") ?? false) && proto != "tcp"

        guard !ruleId.isEmpty && !target.isEmpty else {
            call.resolve(["ok": false, "error": "无效的穿透规则参数"])
            return
        }

        ioQueue.async { [weak self] in
            guard let self = self else { return }
            self.stopTunnelRuleInternal(ruleId)
            guard let (listenFd, boundPort) = self.bindLoopbackSocket(preferredPort: pref) else {
                call.resolve(["ok": false, "error": "启动本地穿透监听失败"])
                return
            }

            let entry = TunnelServerEntry(
                ruleId: ruleId,
                target: target,
                listenFd: listenFd,
                localPort: boundPort,
                proto: proto,
                rewriteHost: rewriteHost
            )
            self.stateLock.lock()
            self.tunnelServers[ruleId] = entry
            self.stateLock.unlock()

            self.ioQueue.async { [weak self] in
                self?.acceptLoop(entry: entry)
            }
            call.resolve(["ok": true, "localPort": boundPort])
        }
    }

    private func acceptLoop(entry: TunnelServerEntry) {
        while !entry.stopped {
            var clientAddr = sockaddr_in()
            var clientLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            let clientFd: Int32 = withUnsafeMutablePointer(to: &clientAddr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                    Darwin.accept(entry.listenFd, saPtr, &clientLen)
                }
            }
            if clientFd < 0 {
                if entry.stopped { break }
                if errno == EINTR { continue }
                break
            }

            var one: Int32 = 1
            setsockopt(clientFd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
            setsockopt(clientFd, IPPROTO_TCP, TCP_NODELAY, &one, socklen_t(MemoryLayout<Int32>.size))

            stateLock.lock()
            let streamId = nextTunnelStreamId
            nextTunnelStreamId += 1
            let rewriteHttp = entry.rewriteHost && entry.proto == "http"
            let remoteHost = rewriteHttp ? Self.formatRemoteHostHeader(entry.target, proto: "http") : ""
            let st = TunnelStreamEntry(
                streamId: streamId,
                ruleId: entry.ruleId,
                fd: clientFd,
                rewriteHttp: rewriteHttp,
                remoteHost: remoteHost,
                target: entry.target,
                localPort: entry.localPort
            )
            tunnelStreams[streamId] = st
            stateLock.unlock()

            notifyListeners("tunnelEvent", data: [
                "type": "open",
                "ruleId": entry.ruleId,
                "streamId": streamId,
                "target": entry.target,
            ])

            ioQueue.async { [weak self] in
                self?.tunnelReadLoop(st: st)
            }
        }
    }

    private func emitTunnelDataChunks(st: TunnelStreamEntry, data: Data) {
        let maxChunk = 32 * 1024
        var off = 0
        while off < data.count {
            let end = min(off + maxChunk, data.count)
            let slice = data.subdata(in: off..<end)
            notifyListeners("tunnelEvent", data: [
                "type": "data",
                "ruleId": st.ruleId,
                "streamId": st.streamId,
                "dataBase64": slice.base64EncodedString(),
            ])
            off = end
        }
    }

    private func tunnelReadLoop(st: TunnelStreamEntry) {
        defer {
            stateLock.lock()
            let removed = tunnelStreams.removeValue(forKey: st.streamId) != nil
            st.closed = true
            stateLock.unlock()
            Darwin.shutdown(st.fd, SHUT_RDWR)
            Darwin.close(st.fd)
            if removed {
                notifyListeners("tunnelEvent", data: [
                    "type": "close",
                    "ruleId": st.ruleId,
                    "streamId": st.streamId,
                ])
            }
        }

        let waitRes = st.readySem.wait(timeout: .now() + .seconds(15))
        if waitRes != .success || !st.readyOk || st.closed {
            return
        }

        var buf = [UInt8](repeating: 0, count: 32 * 1024)
        var reqHeadDone = !st.rewriteHttp
        var reqHeadBuf = Data()

        while !st.closed {
            let n = Darwin.read(st.fd, &buf, buf.count)
            if n < 0 {
                if errno == EINTR { continue }
                break
            }
            if n == 0 { break }
            let chunk = Data(buf[0..<n])
            if !reqHeadDone {
                reqHeadBuf.append(chunk)
                if reqHeadBuf.range(of: Self.crlfCrlf) != nil {
                    reqHeadDone = true
                    let rewritten = Self.rewriteHttp1Request(reqHeadBuf, remoteHost: st.remoteHost, localPort: st.localPort)
                    reqHeadBuf.removeAll(keepingCapacity: false)
                    emitTunnelDataChunks(st: st, data: rewritten)
                } else if reqHeadBuf.count > 64 * 1024 {
                    reqHeadDone = true
                    let raw = reqHeadBuf
                    reqHeadBuf.removeAll(keepingCapacity: false)
                    emitTunnelDataChunks(st: st, data: raw)
                }
                continue
            }
            emitTunnelDataChunks(st: st, data: chunk)
        }

        if !reqHeadDone && !reqHeadBuf.isEmpty && !st.closed {
            emitTunnelDataChunks(st: st, data: reqHeadBuf)
        }
    }

    private func writeAll(fd: Int32, data: Data) -> Bool {
        return data.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.baseAddress else { return true }
            var written = 0
            while written < data.count {
                let n = Darwin.write(fd, base.advanced(by: written), data.count - written)
                if n < 0 {
                    if errno == EINTR { continue }
                    return false
                }
                if n == 0 { return false }
                written += n
            }
            return true
        }
    }

    @objc func tunnelReady(_ call: CAPPluginCall) {
        let streamId = call.getInt("streamId") ?? -1
        let ok = call.getBool("ok") ?? false
        stateLock.lock()
        let st = tunnelStreams[streamId]
        if let st = st {
            st.readyOk = ok
            if !ok {
                tunnelStreams.removeValue(forKey: streamId)
                st.closed = true
            }
            if !st.readySignaled {
                st.readySignaled = true
                st.readySem.signal()
            }
        }
        stateLock.unlock()
        if let st = st, !ok {
            Darwin.shutdown(st.fd, SHUT_RDWR)
            Darwin.close(st.fd)
        }
        call.resolve()
    }

    @objc func tunnelWrite(_ call: CAPPluginCall) {
        let streamId = call.getInt("streamId") ?? -1
        let b64 = call.getString("dataBase64") ?? ""
        tunnelWriteQueue.async { [weak self] in
            guard let self = self else { return }
            self.stateLock.lock()
            let st = self.tunnelStreams[streamId]
            self.stateLock.unlock()
            guard let st = st, !st.closed, let bytes = Data(base64Encoded: b64) else { return }

            var payloadToWrite = bytes
            if st.rewriteHttp && !st.resHeadDone {
                st.resHeadBuf.append(bytes)
                if st.resHeadBuf.range(of: Self.crlfCrlf) != nil {
                    st.resHeadDone = true
                    payloadToWrite = Self.rewriteHttp1Response(
                        st.resHeadBuf,
                        remoteHost: st.remoteHost,
                        target: st.target,
                        localPort: st.localPort
                    )
                    st.resHeadBuf.removeAll(keepingCapacity: false)
                } else if st.resHeadBuf.count > 64 * 1024 {
                    st.resHeadDone = true
                    payloadToWrite = st.resHeadBuf
                    st.resHeadBuf.removeAll(keepingCapacity: false)
                } else {
                    return
                }
            }
            if !self.writeAll(fd: st.fd, data: payloadToWrite) {
                self.stateLock.lock()
                self.tunnelStreams.removeValue(forKey: streamId)
                st.closed = true
                self.stateLock.unlock()
                Darwin.shutdown(st.fd, SHUT_RDWR)
                Darwin.close(st.fd)
            }
        }
        call.resolve()
    }

    @objc func tunnelCloseStream(_ call: CAPPluginCall) {
        let streamId = call.getInt("streamId") ?? -1
        tunnelWriteQueue.async { [weak self] in
            guard let self = self else { return }
            self.stateLock.lock()
            let st = self.tunnelStreams.removeValue(forKey: streamId)
            self.stateLock.unlock()
            guard let st = st else { return }
            if st.rewriteHttp && !st.resHeadDone && !st.resHeadBuf.isEmpty && !st.closed {
                _ = self.writeAll(fd: st.fd, data: st.resHeadBuf)
                st.resHeadDone = true
                st.resHeadBuf.removeAll(keepingCapacity: false)
            }
            st.closed = true
            if !st.readySignaled {
                st.readySignaled = true
                st.readySem.signal()
            }
            Darwin.shutdown(st.fd, SHUT_RDWR)
            Darwin.close(st.fd)
        }
        call.resolve()
    }

    @objc func tunnelStop(_ call: CAPPluginCall) {
        let ruleId = (call.getString("ruleId") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        stopTunnelRuleInternal(ruleId)
        call.resolve(["ok": true])
    }

    // MARK: - External URL

    @objc func openUrl(_ call: CAPPluginCall) {
        let raw = (call.getString("url") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard (raw.hasPrefix("http://") || raw.hasPrefix("https://")), let url = URL(string: raw) else {
            call.resolve(["ok": false, "error": "不支持的链接协议"])
            return
        }
        DispatchQueue.main.async {
            UIApplication.shared.open(url, options: [:]) { success in
                call.resolve(success ? ["ok": true] : ["ok": false, "error": "打开链接失败"])
            }
        }
    }

    // MARK: - Keychain Vault Storage

    private func vaultSecretSetInternal(key: String, value: String) -> Bool {
        let cleanKey = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanKey.isEmpty, let data = value.data(using: .utf8) else { return false }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: cleanKey,
        ]
        SecItemDelete(query as CFDictionary)
        var attrs = query
        attrs[kSecValueData as String] = data
        attrs[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(attrs as CFDictionary, nil) == errSecSuccess
    }

    private func vaultSecretGetInternal(key: String) -> String {
        let cleanKey = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanKey.isEmpty else { return "" }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: cleanKey,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess, let data = item as? Data, let str = String(data: data, encoding: .utf8) else {
            return ""
        }
        return str
    }

    private func vaultSecretDelInternal(key: String) {
        let cleanKey = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanKey.isEmpty else { return }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: cleanKey,
        ]
        SecItemDelete(query as CFDictionary)
    }

    @objc func vaultSecretSet(_ call: CAPPluginCall) {
        let key = call.getString("key") ?? ""
        let value = call.getString("value") ?? ""
        let ok = vaultSecretSetInternal(key: key, value: value)
        call.resolve(["ok": ok, "encrypted": ok])
    }

    @objc func vaultSecretGet(_ call: CAPPluginCall) {
        let key = call.getString("key") ?? ""
        call.resolve(["value": vaultSecretGetInternal(key: key)])
    }

    @objc func vaultSecretDel(_ call: CAPPluginCall) {
        let key = call.getString("key") ?? ""
        vaultSecretDelInternal(key: key)
        call.resolve(["ok": true])
    }

    // MARK: - Embedded Top-Level WKWebView Overlay + HTTP Basic Auth for 127.0.0.1 Tunnels

    private static func isLoopbackWebUrl(_ s: String) -> Bool {
        return s.range(of: "^https?://127\\.0\\.0\\.1:\\d+(/|$)", options: [.regularExpression, .caseInsensitive]) != nil
    }

    private func resolveTunnelForPort(_ port: Int) -> TunnelServerEntry? {
        stateLock.lock()
        defer { stateLock.unlock() }
        if port > 0 {
            if let exact = tunnelServers.values.first(where: { $0.localPort == port }) {
                return exact
            }
        }
        return tunnelServers.values
            .filter { $0.proto != "tcp" }
            .max(by: { $0.createdAtMs < $1.createdAtMs })
    }

    private func emitEmbeddedWebState(key: String, wv: WKWebView, loading: Bool? = nil) {
        var ev: [String: Any] = [
            "key": key,
            "canGoBack": wv.canGoBack,
            "canGoForward": wv.canGoForward,
        ]
        if let loading = loading {
            ev["loading"] = loading
        }
        if let t = wv.title, !t.isEmpty,
           !t.hasPrefix("http://127.0.0.1"), !t.hasPrefix("https://127.0.0.1") {
            ev["title"] = t
        }
        notifyListeners("embeddedWebState", data: ev)
    }

    private func keyForEmbeddedWebView(_ wv: WKWebView) -> String? {
        for (k, entry) in embeddedWebViews where entry.webView === wv {
            return k
        }
        return nil
    }

    public func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        let s = navigationAction.request.url?.absoluteString ?? ""
        if s.isEmpty || s == "about:blank" || Self.isLoopbackWebUrl(s) {
            decisionHandler(.allow)
            return
        }
        if (s.hasPrefix("http://") || s.hasPrefix("https://")), let url = navigationAction.request.url {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    public func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        if let key = keyForEmbeddedWebView(webView) {
            emitEmbeddedWebState(key: key, wv: webView, loading: true)
        }
    }

    public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if let key = keyForEmbeddedWebView(webView) {
            emitEmbeddedWebState(key: key, wv: webView, loading: false)
        }
    }

    public func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if let key = keyForEmbeddedWebView(webView) {
            emitEmbeddedWebState(key: key, wv: webView, loading: false)
        }
    }

    public func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if let key = keyForEmbeddedWebView(webView) {
            emitEmbeddedWebState(key: key, wv: webView, loading: false)
        }
    }

    public func webView(
        _ webView: WKWebView,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        let space = challenge.protectionSpace
        let host = space.host

        // Accept self-signed certs for local 127.0.0.1 tunnels (routers/UNRAID/IoT)
        if space.authenticationMethod == NSURLAuthenticationMethodServerTrust {
            if host == "127.0.0.1", let trust = space.serverTrust {
                completionHandler(.useCredential, URLCredential(trust: trust))
            } else {
                completionHandler(.performDefaultHandling, nil)
            }
            return
        }

        // HTTP Basic / Digest auth on 127.0.0.1 loopback tunnels
        if host == "127.0.0.1" && (
            space.authenticationMethod == NSURLAuthenticationMethodHTTPBasic ||
            space.authenticationMethod == NSURLAuthenticationMethodHTTPDigest ||
            space.authenticationMethod == NSURLAuthenticationMethodDefault
        ) {
            let port = space.port
            let srv = resolveTunnelForPort(port)
            let ruleId = srv?.ruleId ?? ""
            let target = srv?.target ?? "127.0.0.1:\(port)"
            let safeRealm = space.realm ?? ""
            let urlStr = srv != nil
                ? "\(srv!.proto)://127.0.0.1:\(srv!.localPort)/"
                : "http://127.0.0.1:\(port)/"
            let storageKey = !ruleId.isEmpty
                ? "webui_auth::\(ruleId)"
                : "webui_auth::target::\(target.lowercased())"
            let fallbackKey = "webui_auth::target::\(target.lowercased())"
            let attemptKey = "\(srv?.localPort ?? port)::\(safeRealm)"

            let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
            stateLock.lock()
            let prev = recentWebuiAuthAttempts[attemptKey]
            stateLock.unlock()
            let isImmediateRetry = challenge.previousFailureCount > 0 || (prev != nil && (nowMs - prev!.atMs) < 8000)

            var savedRaw = vaultSecretGetInternal(key: storageKey)
            if savedRaw.isEmpty && fallbackKey != storageKey {
                savedRaw = vaultSecretGetInternal(key: fallbackKey)
            }
            var savedUser = ""
            var savedPass = ""
            var hasSaved = false
            if let data = savedRaw.data(using: .utf8),
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let u = obj["u"] as? String, let p = obj["p"] as? String {
                savedUser = u
                savedPass = p
                hasSaved = true
            }

            if hasSaved && !isImmediateRetry {
                stateLock.lock()
                recentWebuiAuthAttempts[attemptKey] = AuthAttemptRecord(atMs: nowMs, usedSaved: true, username: savedUser)
                stateLock.unlock()
                let cred = URLCredential(user: savedUser, password: savedPass, persistence: .forSession)
                completionHandler(.useCredential, cred)
                return
            }

            var hadSavedCred = false
            let prefillUser = prev?.username ?? savedUser
            if isImmediateRetry && prev?.usedSaved == true {
                hadSavedCred = true
                vaultSecretDelInternal(key: storageKey)
                if fallbackKey != storageKey {
                    vaultSecretDelInternal(key: fallbackKey)
                }
            }

            stateLock.lock()
            let seq = nextWebuiAuthSeq
            nextWebuiAuthSeq += 1
            let reqId = "auth-ios-\(nowMs)-\(seq)"
            pendingWebuiAuths[reqId] = PendingWebuiAuth(
                completion: completionHandler,
                storageKey: storageKey,
                fallbackKey: fallbackKey,
                attemptKey: attemptKey
            )
            stateLock.unlock()

            notifyListeners("webuiAuthRequest", data: [
                "reqId": reqId,
                "url": urlStr,
                "target": target,
                "ruleId": ruleId,
                "realm": safeRealm,
                "scheme": space.authenticationMethod == NSURLAuthenticationMethodHTTPDigest ? "digest" : "basic",
                "isRetry": isImmediateRetry,
                "hadSavedCred": hadSavedCred,
                "savedUsername": prefillUser,
            ])
            return
        }

        completionHandler(.performDefaultHandling, nil)
    }

    @objc func respondWebuiAuth(_ call: CAPPluginCall) {
        let reqId = call.getString("reqId") ?? ""
        let canceled = call.getBool("canceled") ?? false
        let username = call.getString("username") ?? ""
        let password = call.getString("password") ?? ""
        let remember = call.getBool("remember") ?? false

        stateLock.lock()
        let pending = pendingWebuiAuths.removeValue(forKey: reqId)
        stateLock.unlock()

        guard let pending = pending, !pending.resolved else {
            call.resolve(["ok": false])
            return
        }
        pending.resolved = true

        if canceled {
            stateLock.lock()
            recentWebuiAuthAttempts.removeValue(forKey: pending.attemptKey)
            stateLock.unlock()
            DispatchQueue.main.async {
                pending.completion(.cancelAuthenticationChallenge, nil)
            }
            call.resolve(["ok": true])
            return
        }

        if remember && !pending.storageKey.isEmpty {
            if let data = try? JSONSerialization.data(withJSONObject: ["u": username, "p": password]),
               let jsonStr = String(data: data, encoding: .utf8) {
                _ = vaultSecretSetInternal(key: pending.storageKey, value: jsonStr)
            }
        }
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        stateLock.lock()
        recentWebuiAuthAttempts[pending.attemptKey] = AuthAttemptRecord(atMs: nowMs, usedSaved: false, username: username)
        stateLock.unlock()

        let cred = URLCredential(user: username, password: password, persistence: .forSession)
        DispatchQueue.main.async {
            pending.completion(.useCredential, cred)
        }
        call.resolve(["ok": true])
    }

    @objc func clearWebuiAuth(_ call: CAPPluginCall) {
        let deviceId = (call.getString("deviceId") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let ruleId = (call.getString("ruleId") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let target = (call.getString("target") ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

        if !ruleId.isEmpty {
            vaultSecretDelInternal(key: "webui_auth::\(ruleId)")
            if !deviceId.isEmpty && !ruleId.hasPrefix("\(deviceId)::") {
                vaultSecretDelInternal(key: "webui_auth::\(deviceId)::\(ruleId)")
            }
        }
        if !target.isEmpty {
            vaultSecretDelInternal(key: "webui_auth::target::\(target)")
        }
        stateLock.lock()
        recentWebuiAuthAttempts.removeAll()
        stateLock.unlock()

        // Clear session credentials stored in URLCredentialStorage for 127.0.0.1
        let storage = URLCredentialStorage.shared
        for (space, creds) in storage.allCredentials where space.host == "127.0.0.1" {
            for (_, cred) in creds {
                storage.remove(cred, for: space)
            }
        }
        call.resolve(["ok": true])
    }

    @objc func embeddedWebSync(_ call: CAPPluginCall) {
        let key = (call.getString("key") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let urlStr = (call.getString("url") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let visible = call.getBool("visible") ?? false
        let left = call.getDouble("left") ?? 0
        let top = call.getDouble("top") ?? 0
        let width = call.getDouble("width") ?? 0
        let height = call.getDouble("height") ?? 0
        let vpW = call.getDouble("viewportWidth") ?? 1
        let vpH = call.getDouble("viewportHeight") ?? 1

        guard !key.isEmpty else {
            call.resolve(["ok": false])
            return
        }

        DispatchQueue.main.async { [weak self] in
            guard let self = self, let capWv = self.bridge?.webView else {
                call.resolve(["ok": false])
                return
            }

            if urlStr.isEmpty || !Self.isLoopbackWebUrl(urlStr) {
                if let entry = self.embeddedWebViews[key] {
                    entry.webView.isHidden = true
                }
                call.resolve(["ok": true])
                return
            }

            let entry: EmbeddedWebEntry
            if let existing = self.embeddedWebViews[key] {
                entry = existing
            } else {
                let cfg = WKWebViewConfiguration()
                cfg.allowsInlineMediaPlayback = true
                cfg.websiteDataStore = .default()
                let wv = WKWebView(frame: .zero, configuration: cfg)
                wv.navigationDelegate = self
                wv.isOpaque = false
                wv.backgroundColor = UIColor(red: 11.0 / 255.0, green: 17.0 / 255.0, blue: 32.0 / 255.0, alpha: 1.0)
                wv.scrollView.backgroundColor = wv.backgroundColor
                wv.allowsBackForwardNavigationGestures = true
                capWv.addSubview(wv)
                entry = EmbeddedWebEntry(key: key, webView: wv)
                self.embeddedWebViews[key] = entry
            }

            let capBounds = capWv.bounds
            if capBounds.width > 0 && capBounds.height > 0 && vpW > 0 && vpH > 0 && width > 4 && height > 4 {
                let sx = capBounds.width / CGFloat(vpW)
                let sy = capBounds.height / CGFloat(vpH)
                let nextFrame = CGRect(
                    x: CGFloat(left) * sx,
                    y: CGFloat(top) * sy,
                    width: max(1, CGFloat(width) * sx),
                    height: max(1, CGFloat(height) * sy)
                )
                if entry.webView.frame != nextFrame {
                    entry.webView.frame = nextFrame
                }
            }

            if urlStr != entry.currentHomeUrl, let targetURL = URL(string: urlStr) {
                entry.currentHomeUrl = urlStr
                entry.webView.load(URLRequest(url: targetURL))
            }

            let shouldShow = visible && width > 10 && height > 10
            entry.webView.isHidden = !shouldShow
            if shouldShow {
                capWv.bringSubviewToFront(entry.webView)
            }
            call.resolve(["ok": true])
        }
    }

    @objc func embeddedWebAction(_ call: CAPPluginCall) {
        let key = (call.getString("key") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let action = (call.getString("action") ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let urlStr = (call.getString("url") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)

        DispatchQueue.main.async { [weak self] in
            guard let self = self else {
                call.resolve(["ok": true])
                return
            }
            if let entry = self.embeddedWebViews[key] {
                let wv = entry.webView
                switch action {
                case "back":
                    if wv.canGoBack { wv.goBack() }
                case "forward":
                    if wv.canGoForward { wv.goForward() }
                case "reload":
                    wv.reload()
                case "home":
                    if !urlStr.isEmpty && Self.isLoopbackWebUrl(urlStr), let u = URL(string: urlStr) {
                        entry.currentHomeUrl = urlStr
                        wv.load(URLRequest(url: u))
                    } else if let u = URL(string: entry.currentHomeUrl) {
                        wv.load(URLRequest(url: u))
                    }
                case "hide":
                    wv.isHidden = true
                case "destroy":
                    self.embeddedWebViews.removeValue(forKey: key)
                    wv.stopLoading()
                    wv.navigationDelegate = nil
                    wv.removeFromSuperview()
                default:
                    break
                }
            }
            call.resolve(["ok": true])
        }
    }

    // MARK: - BandwagonHost KiwiVM API (Native HTTPS, Zero CORS)

    private static func formEncode(_ value: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
    }

    @objc func kiwivmCall(_ call: CAPPluginCall) {
        let veid = (call.getString("veid") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let apiKey = (call.getString("apiKey") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let endpoint = (call.getString("endpoint") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let params = call.getObject("params")

        guard !veid.isEmpty && !apiKey.isEmpty else {
            call.resolve(["ok": false, "error": "请填写完整的 VEID 和 API Key"])
            return
        }
        guard Self.kiwivmAllowedEndpoints.contains(endpoint),
              let url = URL(string: "https://api.64clouds.com/v1/\(endpoint)") else {
            call.resolve(["ok": false, "error": "不支持的 KiwiVM 接口: \(endpoint)"])
            return
        }

        var parts = [
            "veid=\(Self.formEncode(veid))",
            "api_key=\(Self.formEncode(apiKey))",
        ]
        if let params = params {
            for (k, v) in params {
                if v is NSNull { continue }
                parts.append("\(Self.formEncode(k))=\(Self.formEncode(String(describing: v)))")
            }
        }
        let bodyData = Data(parts.joined(separator: "&").utf8)

        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 22)
        req.httpMethod = "POST"
        req.httpBody = bodyData
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        req.setValue("WANG-Control/\(appVersionName)", forHTTPHeaderField: "User-Agent")

        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 22
        cfg.timeoutIntervalForResource = 22
        let session = URLSession(configuration: cfg)
        session.dataTask(with: req) { data, resp, error in
            defer { session.invalidateAndCancel() }
            if let error = error {
                let nsErr = error as NSError
                let msg = nsErr.code == NSURLErrorTimedOut
                    ? "请求搬瓦工 KiwiVM API 超时（22s），请稍后重试"
                    : "连接搬瓦工 KiwiVM API 失败：\(error.localizedDescription)"
                call.resolve(["ok": false, "error": msg])
                return
            }
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            guard let data = data,
                  let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                let msg = (200..<300).contains(code)
                    ? "KiwiVM 返回了无效的 JSON 响应"
                    : "KiwiVM 接口请求失败 (HTTP \(code))"
                call.resolve(["ok": false, "error": msg])
                return
            }
            let errCode = (parsed["error"] as? Int) ?? 0
            if !(200..<300).contains(code) || errCode != 0 {
                let rawMsg = (parsed["message"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                var friendly = !rawMsg.isEmpty ? rawMsg : "KiwiVM 返回错误码 \(errCode != 0 ? errCode : code)"
                let probe = "\(errCode) \(rawMsg)".lowercased()
                if probe.contains("authentication") || probe.contains("invalid") || probe.contains("700005") || probe.contains("700001") {
                    friendly = "认证失败（VEID 或 API Key 不正确）：\(!rawMsg.isEmpty ? rawMsg : "code \(errCode)")"
                }
                call.resolve(["ok": false, "data": parsed, "error": friendly])
                return
            }
            call.resolve(["ok": true, "data": parsed])
        }.resume()
    }

    // MARK: - In-App Update Check (.ipa for Self-Signing / Feather / SideStore)

    private static func normalizeRepo(_ raw: String?) -> String {
        let clean = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if clean.isEmpty { return defaultGitHubRepo }
        let low = clean.lowercased()
        if low == "ww7argentina-debug/timcontrol" || low == "wwintj/timcontrol" {
            return defaultGitHubRepo
        }
        return clean
    }

    private final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate {
        func urlSession(
            _ session: URLSession,
            task: URLSessionTask,
            willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest,
            completionHandler: @escaping (URLRequest?) -> Void
        ) {
            completionHandler(nil)
        }
    }

    private static func parseTagFromLocation(_ loc: String?) -> String {
        guard let loc = loc, let range = loc.range(of: "/releases/tag/") else { return "" }
        let suffix = String(loc[range.upperBound...])
        let cleaned = suffix.components(separatedBy: CharacterSet(charactersIn: "?#/")).first?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return cleaned.rangeOfCharacter(from: .decimalDigits) != nil ? cleaned : ""
    }

    private static func compareSemver(_ a: String, _ b: String) -> Int {
        let pa = a.replacingOccurrences(of: "^v", with: "", options: .regularExpression).split(separator: ".").map { Int($0) ?? 0 }
        let pb = b.replacingOccurrences(of: "^v", with: "", options: .regularExpression).split(separator: ".").map { Int($0) ?? 0 }
        let n = max(pa.count, pb.count)
        for i in 0..<n {
            let da = i < pa.count ? pa[i] : 0
            let db = i < pb.count ? pb[i] : 0
            if da != db { return da > db ? 1 : -1 }
        }
        return 0
    }

    private func buildPublicUpdatePayload(repo: String, tag: String) -> [String: Any] {
        let currentVer = appVersionName.replacingOccurrences(of: "^v", with: "", options: .regularExpression)
        let latestVer = tag.replacingOccurrences(of: "^v", with: "", options: .regularExpression)
        let hasUpdate = !latestVer.isEmpty && Self.compareSemver(latestVer, currentVer) > 0
        let assetName = "WangControl-\(latestVer)-ios-unsigned.ipa"
        let htmlUrl = "https://github.com/\(repo)/releases/tag/\(tag)"
        let browserUrl = "https://github.com/\(repo)/releases/download/\(tag)/\(assetName)"
        return [
            "hasUpdate": hasUpdate,
            "currentVersion": currentVer,
            "latestVersion": latestVer,
            "releaseUrl": htmlUrl,
            "assetName": assetName,
            "assetUrl": browserUrl,
            "browserUrl": browserUrl,
        ]
    }

    private func resolveLatestPublicTag(repo: String, userAgent: String, completion: @escaping (String) -> Void) {
        // 1. Primary (0 GitHub API quota, never 403): /releases/latest 302 Location redirect
        let tryMirror = {
            guard let mUrl = URL(string: "https://gh-proxy.com/https://github.com/\(repo)/releases/latest/download/wangcontrol-ios-source.json") else {
                completion("")
                return
            }
            var mReq = URLRequest(url: mUrl, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
            mReq.setValue(userAgent, forHTTPHeaderField: "User-Agent")
            let mCfg = URLSessionConfiguration.ephemeral
            mCfg.timeoutIntervalForRequest = 10
            let mSess = URLSession(configuration: mCfg)
            mSess.dataTask(with: mReq) { data, resp, _ in
                defer { mSess.invalidateAndCancel() }
                let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
                if code == 200,
                   let data = data,
                   let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                   let apps = root["apps"] as? [[String: Any]],
                   let versions = apps.first?["versions"] as? [[String: Any]],
                   let rawVer = versions.first?["version"] as? String {
                    let v = rawVer.replacingOccurrences(of: "^v", with: "", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
                    if !v.isEmpty {
                        completion("v\(v)")
                        return
                    }
                }
                completion("")
            }.resume()
        }

        guard let redirUrl = URL(string: "https://github.com/\(repo)/releases/latest") else {
            tryMirror()
            return
        }
        var req = URLRequest(url: redirUrl, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        req.httpMethod = "GET"
        req.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 10
        let delegate = NoRedirectDelegate()
        let session = URLSession(configuration: cfg, delegate: delegate, delegateQueue: nil)
        session.dataTask(with: req) { _, resp, _ in
            defer { session.invalidateAndCancel() }
            if let httpResp = resp as? HTTPURLResponse, (300..<400).contains(httpResp.statusCode) {
                let loc = httpResp.value(forHTTPHeaderField: "Location")
                let tag = Self.parseTagFromLocation(loc)
                if !tag.isEmpty {
                    completion(tag)
                    return
                }
            }
            tryMirror()
        }.resume()
    }

    @objc func checkUpdate(_ call: CAPPluginCall) {
        let repo = Self.normalizeRepo(call.getString("repo"))
        let token = (call.getString("token") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let userAgent = "WangControl/\(appVersionName)"

        let queryGitHubAPI: () -> Void = { [weak self] in
            guard let self = self else { return }
            guard let url = URL(string: "https://api.github.com/repos/\(repo)/releases/latest") else {
                call.reject("检查更新地址无效")
                return
            }

            var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
            req.httpMethod = "GET"
            req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
            req.setValue(userAgent, forHTTPHeaderField: "User-Agent")
            if !token.isEmpty {
                req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            }

            let cfg = URLSessionConfiguration.ephemeral
            cfg.timeoutIntervalForRequest = 15
            let session = URLSession(configuration: cfg)
            session.dataTask(with: req) { [weak self] data, resp, error in
                defer { session.invalidateAndCancel() }
                guard let self = self else { return }
                if let error = error {
                    call.reject(error.localizedDescription)
                    return
                }
                let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
                if code == 403 && !token.isEmpty {
                    self.resolveLatestPublicTag(repo: repo, userAgent: userAgent) { pubTag in
                        if !pubTag.isEmpty {
                            call.resolve(self.buildPublicUpdatePayload(repo: repo, tag: pubTag))
                        } else {
                            call.reject("检查更新失败 (HTTP \(code))")
                        }
                    }
                    return
                }
                if code == 404 {
                    call.reject("暂未检测到可用更新包，请稍后重试")
                    return
                }
                guard (200..<300).contains(code),
                      let data = data,
                      let rel = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                    call.reject("检查更新失败 (HTTP \(code))")
                    return
                }
                let currentVer = self.appVersionName.replacingOccurrences(of: "^v", with: "", options: .regularExpression)
                let rawTag = (rel["tag_name"] as? String) ?? ""
                let latestVer = rawTag.replacingOccurrences(of: "^v", with: "", options: .regularExpression)
                let hasUpdate = !latestVer.isEmpty && Self.compareSemver(latestVer, currentVer) > 0
                let htmlUrl = (rel["html_url"] as? String) ?? ""

                var assetName = ""
                var assetApiUrl = ""
                var assetBrowserUrl = ""
                if let assets = rel["assets"] as? [[String: Any]] {
                    for a in assets {
                        let name = (a["name"] as? String) ?? ""
                        if name.hasSuffix("-ios-unsigned.ipa") || (assetName.isEmpty && name.hasSuffix(".ipa")) {
                            assetName = name
                            assetApiUrl = (a["url"] as? String) ?? ""
                            assetBrowserUrl = (a["browser_download_url"] as? String) ?? ""
                            if name.hasSuffix("-ios-unsigned.ipa") { break }
                        }
                    }
                }

                call.resolve([
                    "hasUpdate": hasUpdate,
                    "currentVersion": currentVer,
                    "latestVersion": latestVer,
                    "releaseUrl": htmlUrl,
                    "assetName": assetName,
                    "assetUrl": !token.isEmpty && !assetApiUrl.isEmpty ? assetApiUrl : assetBrowserUrl,
                    "browserUrl": !assetBrowserUrl.isEmpty ? assetBrowserUrl : htmlUrl,
                ])
            }.resume()
        }

        if token.isEmpty {
            resolveLatestPublicTag(repo: repo, userAgent: userAgent) { [weak self] pubTag in
                guard let self = self else { return }
                if !pubTag.isEmpty {
                    call.resolve(self.buildPublicUpdatePayload(repo: repo, tag: pubTag))
                } else {
                    queryGitHubAPI()
                }
            }
        } else {
            queryGitHubAPI()
        }
    }

    @objc func installUpdate(_ call: CAPPluginCall) {
        let browserUrl = (call.getString("browserUrl") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let assetUrl = (call.getString("assetUrl") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let targetStr = !browserUrl.isEmpty ? browserUrl : assetUrl

        guard !targetStr.isEmpty, let url = URL(string: targetStr) else {
            call.reject("未找到可用的 iOS 安装包链接")
            return
        }

        DispatchQueue.main.async {
            UIPasteboard.general.string = targetStr
            UIApplication.shared.open(url, options: [:]) { success in
                if success {
                    call.resolve([
                        "ok": true,
                        "message": "已在 Safari 打开新版 .ipa 下载（链接已同步复制），下载后导入 Feather / 轻松签 / SideStore 即可覆盖更新",
                    ])
                } else {
                    call.reject("无法打开下载页面，链接已复制到剪贴板")
                }
            }
        }
    }

    // MARK: - Fullscreen & Screen Orientation

    @objc func toggleFullscreen(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let vc = self?.bridge?.viewController as? WangControlViewController else {
                call.resolve(["fullscreen": false])
                return
            }
            let next = !vc.isImmersiveHidden
            vc.applyImmersive(next)
            self?.notifyListeners("fullscreenChanged", data: ["fullscreen": next])
            call.resolve(["fullscreen": next])
        }
    }

    @objc func isFullscreen(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            let fs = (self?.bridge?.viewController as? WangControlViewController)?.isImmersiveHidden ?? false
            call.resolve(["fullscreen": fs])
        }
    }

    @objc func setOrientation(_ call: CAPPluginCall) {
        let mode = call.getString("orientation") ?? "auto"
        let immersive = call.getBool("immersive")
        DispatchQueue.main.async { [weak self] in
            guard let vc = self?.bridge?.viewController as? WangControlViewController else {
                call.resolve(["ok": false])
                return
            }
            vc.applyOrientation(mode: mode, immersive: immersive)
            if let imm = immersive {
                self?.notifyListeners("fullscreenChanged", data: ["fullscreen": imm])
            }
            call.resolve(["ok": true])
        }
    }
}
