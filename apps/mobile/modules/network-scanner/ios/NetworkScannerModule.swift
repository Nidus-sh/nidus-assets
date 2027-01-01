import Darwin
import ExpoModulesCore
import Foundation
import Network
import UIKit

private final class LockedBox<Value>: @unchecked Sendable {
  private let lock = NSLock()
  private var value: Value

  init(_ value: Value) {
    self.value = value
  }

  func withLock<R>(_ body: (inout Value) -> R) -> R {
    lock.lock()
    defer { lock.unlock() }
    return body(&value)
  }
}

private struct ScanRequestOptions: Decodable, Sendable {
  var subnets: [String]?
  var snmpCommunity: String?
  var snmpPort: Int?
  var snmpTimeoutMs: Int?
  var mdnsWaitMs: Int?
  var concurrency: Int?
  var enableMdns: Bool?
  var enableSnmp: Bool?
  var enableTcpProbe: Bool?
  var enableReverseDns: Bool?
}

private struct NetworkInfoPayload: Encodable, Sendable {
  let onWifi: Bool
  let interfaceName: String?
  let ipAddress: String?
  let subnet: String?
  let deviceName: String
}

private struct RawScannedDevicePayload: Encodable, Sendable {
  let ipAddress: String
  let macAddress: String?
  let hostname: String?
  let instanceName: String?
  let manufacturer: String?
  let model: String?
  let serial: String?
  let sysDescr: String?
  let sysObjectId: String?
  let sysLocation: String?
  let sysServices: Int?
  let mdnsServices: [String]?
  let methods: [String]
}

private struct ScanResponsePayload: Encodable, Sendable {
  let subnets: [String]
  let durationMs: Int
  let rawDevices: [RawScannedDevicePayload]
}

private struct MdnsRecord: Sendable {
  var ipAddress: String
  var hostname: String?
  var instanceName: String?
  var manufacturer: String?
  var model: String?
  var serial: String?
  var services: [String]
}

private struct SnmpRecord: Sendable {
  let sysDescr: String?
  let sysObjectId: String?
  let sysName: String?
  let sysLocation: String?
  let sysServices: Int?
  let manufacturer: String?
  let model: String?
  let serial: String?
  let macAddress: String?
}

private enum ScanError: LocalizedError {
  case alreadyRunning
  case cancelled
  case invalidOptions(String)

  var errorDescription: String? {
    switch self {
    case .alreadyRunning:
      return "A network scan is already running on this device."
    case .cancelled:
      return "Network scan cancelled."
    case .invalidOptions(let msg):
      return msg
    }
  }
}

private let mdnsServiceTypes: [String] = [
  "_ipp._tcp",
  "_ipps._tcp",
  "_printer._tcp",
  "_pdl-datastream._tcp",
  "_http._tcp",
  "_https._tcp",
  "_smb._tcp",
  "_ssh._tcp",
  "_airplay._tcp",
  "_googlecast._tcp",
  "_hap._tcp",
  "_axis-video._tcp",
  "_rtsp._tcp",
]

private let maxHostsPerSubnet = 1022
private let maxSubnets = 16

/// On-demand Wi-Fi LAN scanner for iOS / iPadOS (mDNS via NWBrowser, TCP probe, SNMP v1/v2c, rDNS).
/// Does not read the OS ARP table (blocked by iOS sandbox); SNMP `ifPhysAddress` recovers MACs on SNMP hardware.
public final class NetworkScannerModule: Module, @unchecked Sendable {
  private let cancelState = LockedBox<(active: Bool, cancelled: Bool)>((false, false))

  public func definition() -> ModuleDefinition {
    Name("NetworkScanner")
    Events("onProgress")

    AsyncFunction("getNetworkInfo") { () async -> String in
      let deviceName = await MainActor.run { UIDevice.current.name }
      let info = detectWifiInterface(deviceName: deviceName)
      return encodeJson(info) ?? "{\"onWifi\":false,\"deviceName\":\"iOS\"}"
    }

    Function("cancel") { [weak self] () -> Bool in
      guard let self else { return false }
      return self.cancelState.withLock { state in
        guard state.active else { return false }
        state.cancelled = true
        return true
      }
    }

    AsyncFunction("scan") { [weak self] (optionsJson: String) async throws -> String in
      guard let self else { throw ScanError.cancelled }
      let startedLock = self.cancelState.withLock { state -> Bool in
        if state.active { return false }
        state.active = true
        state.cancelled = false
        return true
      }
      if !startedLock {
        throw ScanError.alreadyRunning
      }
      defer {
        self.cancelState.withLock { state in
          state.active = false
          state.cancelled = false
        }
      }

      let options = decodeOptions(optionsJson)
      let isCancelled: @Sendable () -> Bool = { [weak self] in
        self?.cancelState.withLock { $0.cancelled } ?? true
      }
      let emit: @Sendable (String, String, Int?) -> Void = { [weak self] stage, message, found in
        guard let self, !isCancelled() else { return }
        var body: [String: Any] = ["stage": stage, "message": message]
        if let found { body["found"] = found }
        self.sendEvent("onProgress", body)
      }

      let result = try await runMobileScan(options: options, isCancelled: isCancelled, emit: emit)
      guard let json = encodeJson(result) else {
        throw ScanError.invalidOptions("Failed to encode scan result.")
      }
      return json
    }
  }
}

private func encodeJson<T: Encodable>(_ value: T) -> String? {
  guard let data = try? JSONEncoder().encode(value) else { return nil }
  return String(data: data, encoding: .utf8)
}

private func decodeOptions(_ json: String) -> ScanRequestOptions {
  guard let data = json.data(using: .utf8),
        let parsed = try? JSONDecoder().decode(ScanRequestOptions.self, from: data)
  else {
    return ScanRequestOptions()
  }
  return parsed
}

/* ----------------------------- IPv4 / Interface helpers ----------------------------- */

private func ipv4ToInt(_ ip: String) -> UInt32? {
  let parts = ip.split(separator: ".")
  guard parts.count == 4 else { return nil }
  var result: UInt32 = 0
  for part in parts {
    guard let octet = UInt32(part), octet <= 255 else { return nil }
    result = (result << 8) | octet
  }
  return result
}

private func intToIpv4(_ value: UInt32) -> String {
  "\((value >> 24) & 255).\((value >> 16) & 255).\((value >> 8) & 255).\(value & 255)"
}

private func validUnicastIpv4(_ ip: String) -> String? {
  guard let value = ipv4ToInt(ip) else { return nil }
  let first = (value >> 24) & 255
  if first == 0 || first == 127 || first >= 224 { return nil }
  return intToIpv4(value)
}

private func parseSubnetCidr(_ raw: String) -> (network: UInt32, prefix: Int, cidr: String)? {
  let parts = raw.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: "/")
  guard parts.count == 2,
        let ipVal = ipv4ToInt(String(parts[0])),
        let prefix = Int(parts[1]),
        prefix >= 16, prefix <= 32
  else { return nil }
  let mask: UInt32 = prefix == 0 ? 0 : (~UInt32(0) << UInt32(32 - prefix))
  let network = ipVal & mask
  return (network, prefix, "\(intToIpv4(network))/\(prefix)")
}

private func expandCidrHosts(_ cidr: String, cap: Int = maxHostsPerSubnet) -> [String] {
  guard let parsed = parseSubnetCidr(cidr) else { return [] }
  if parsed.prefix == 32 {
    return validUnicastIpv4(intToIpv4(parsed.network)).map { [$0] } ?? []
  }
  let hostBits = 32 - parsed.prefix
  let total: UInt64 = 1 << UInt64(hostBits)
  let start: UInt64 = parsed.prefix == 31 ? UInt64(parsed.network) : UInt64(parsed.network) + 1
  let end: UInt64 = parsed.prefix == 31 ? UInt64(parsed.network) + 1 : UInt64(parsed.network) + total - 2
  var hosts: [String] = []
  hosts.reserveCapacity(min(cap, Int(max(0, end - start + 1))))
  var addr = start
  while addr <= end && hosts.count < cap {
    if let ip = validUnicastIpv4(intToIpv4(UInt32(addr & 0xffffffff))) {
      hosts.append(ip)
    }
    addr += 1
  }
  return hosts
}

private func detectWifiInterface(deviceName: String) -> NetworkInfoPayload {
  var ifaddrPtr: UnsafeMutablePointer<ifaddrs>?
  guard getifaddrs(&ifaddrPtr) == 0, let firstAddr = ifaddrPtr else {
    return NetworkInfoPayload(onWifi: false, interfaceName: nil, ipAddress: nil, subnet: nil, deviceName: deviceName)
  }
  defer { freeifaddrs(ifaddrPtr) }

  var best: (name: String, ip: String, subnet: String, priority: Int)?
  var cursor: UnsafeMutablePointer<ifaddrs>? = firstAddr
  while let ptr = cursor {
    defer { cursor = ptr.pointee.ifa_next }
    let flags = Int32(ptr.pointee.ifa_flags)
    guard (flags & IFF_UP) != 0,
          (flags & IFF_RUNNING) != 0,
          (flags & IFF_LOOPBACK) == 0,
          let addr = ptr.pointee.ifa_addr,
          addr.pointee.sa_family == UInt8(AF_INET),
          let maskAddr = ptr.pointee.ifa_netmask
    else { continue }

    let name = String(cString: ptr.pointee.ifa_name)
    // Skip cellular / VPN tunnel interfaces.
    if name.hasPrefix("pdp_ip") || name.hasPrefix("utun") || name.hasPrefix("ipsec") || name.hasPrefix("awdl") || name.hasPrefix("llw") {
      continue
    }

    var sin = sockaddr_in()
    memcpy(&sin, addr, MemoryLayout<sockaddr_in>.size)
    let ipInt = UInt32(bigEndian: sin.sin_addr.s_addr)
    let ipStr = intToIpv4(ipInt)
    guard validUnicastIpv4(ipStr) != nil else { continue }

    var maskSin = sockaddr_in()
    memcpy(&maskSin, maskAddr, MemoryLayout<sockaddr_in>.size)
    let maskInt = UInt32(bigEndian: maskSin.sin_addr.s_addr)
    let rawPrefix = maskInt.nonzeroBitCount
    let clampedPrefix = max(22, min(32, rawPrefix))
    let clampedMask: UInt32 = clampedPrefix == 0 ? 0 : (~UInt32(0) << UInt32(32 - clampedPrefix))
    let netInt = ipInt & clampedMask
    let cidr = "\(intToIpv4(netInt))/\(clampedPrefix)"
    let priority = name == "en0" ? 2 : 1
    if best == nil || priority > best!.priority {
      best = (name, ipStr, cidr, priority)
    }
  }

  if let best {
    return NetworkInfoPayload(
      onWifi: true,
      interfaceName: best.name,
      ipAddress: best.ip,
      subnet: best.subnet,
      deviceName: deviceName
    )
  }
  return NetworkInfoPayload(onWifi: false, interfaceName: nil, ipAddress: nil, subnet: nil, deviceName: deviceName)
}

/* ----------------------------- Main Scan Orchestrator ----------------------------- */

private func runMobileScan(
  options: ScanRequestOptions,
  isCancelled: @escaping @Sendable () -> Bool,
  emit: @escaping @Sendable (String, String, Int?) -> Void
) async throws -> ScanResponsePayload {
  let started = Date()
  if isCancelled() { throw ScanError.cancelled }

  let enableMdns = options.enableMdns ?? true
  let enableSnmp = options.enableSnmp ?? true
  let enableTcpProbe = options.enableTcpProbe ?? true
  let enableReverseDns = options.enableReverseDns ?? true
  let snmpCommunity = (options.snmpCommunity?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : String($0.prefix(128)) } ?? "public"
  let snmpPort = max(1, min(65535, options.snmpPort ?? 161))
  let snmpTimeoutMs = max(300, min(5000, options.snmpTimeoutMs ?? 1200))
  let mdnsWaitMs = max(1000, min(10000, options.mdnsWaitMs ?? 3000))
  let concurrency = max(1, min(48, options.concurrency ?? 24))

  var subnets: [String] = []
  if let requested = options.subnets, !requested.isEmpty {
    var seen = Set<String>()
    for raw in requested {
      let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      if trimmed.isEmpty { continue }
      guard let parsed = parseSubnetCidr(trimmed) else {
        throw ScanError.invalidOptions("Subnet \"\(trimmed)\" must be an IPv4 CIDR between /16 and /32.")
      }
      if seen.insert(parsed.cidr).inserted {
        subnets.append(parsed.cidr)
      }
    }
    if subnets.count > maxSubnets {
      throw ScanError.invalidOptions("Scan at most \(maxSubnets) subnets at a time.")
    }
  } else {
    let detected = detectWifiInterface(deviceName: "iOS")
    if let subnet = detected.subnet {
      subnets = [subnet]
    }
  }

  var hostSet = Set<String>()
  var builtHosts: [String] = []
  for cidr in subnets {
    for ip in expandCidrHosts(cidr) where hostSet.insert(ip).inserted {
      builtHosts.append(ip)
    }
  }
  let targetHosts = builtHosts

  emit("init", "Scanning \(subnets.count) subnet(s) (\(targetHosts.count) host addresses)…", nil)
  if isCancelled() { throw ScanError.cancelled }

  let mdnsBox = LockedBox<[String: MdnsRecord]>([:])
  let tcpBox = LockedBox<Set<String>>([])

  if enableMdns || enableTcpProbe {
    let label = [enableMdns ? "mDNS" : nil, enableTcpProbe ? "TCP" : nil].compactMap { $0 }.joined(separator: " and ")
    emit("arp_mdns", "Discovering Wi-Fi devices via \(label)…", nil)
  }

  await withTaskGroup(of: Void.self) { group in
    if enableMdns {
      group.addTask {
        let found = await discoverMdnsServices(waitMs: mdnsWaitMs, isCancelled: isCancelled)
        mdnsBox.withLock { dict in
          for (ip, rec) in found {
            dict[ip] = rec
          }
        }
      }
    }
    if enableTcpProbe && !targetHosts.isEmpty {
      group.addTask {
        let reachable = await probeTcpSubnet(hosts: targetHosts, concurrency: min(48, concurrency * 2), timeoutMs: 250, isCancelled: isCancelled)
        tcpBox.withLock { $0.formUnion(reachable) }
      }
    }
  }
  if isCancelled() { throw ScanError.cancelled }

  let mdnsByIp = mdnsBox.withLock { $0 }
  let tcpReachable = tcpBox.withLock { $0 }

  var snmpTargets = Set<String>(mdnsByIp.keys)
  snmpTargets.formUnion(tcpReachable)
  if !enableTcpProbe {
    snmpTargets.formUnion(targetHosts)
  }
  let snmpIps = Array(snmpTargets).sorted()
  var snmpByIp: [String: SnmpRecord] = [:]

  if enableSnmp && !snmpIps.isEmpty {
    emit("snmp", "Querying SNMP on \(snmpIps.count) host(s)…", snmpIps.count)
    snmpByIp = await querySnmpBatch(
      ips: snmpIps,
      community: snmpCommunity,
      port: snmpPort,
      timeoutMs: snmpTimeoutMs,
      concurrency: concurrency,
      isCancelled: isCancelled
    )
  }
  if isCancelled() { throw ScanError.cancelled }

  var allIps = Set<String>(mdnsByIp.keys)
  allIps.formUnion(snmpByIp.keys)
  allIps.formUnion(tcpReachable)
  let sortedIps = Array(allIps).sorted()

  var rdnsByIp: [String: String] = [:]
  if enableReverseDns && !sortedIps.isEmpty {
    emit("rdns", "Resolving hostnames for \(sortedIps.count) device(s)…", sortedIps.count)
    rdnsByIp = await resolveReverseDnsBatch(ips: sortedIps, concurrency: 16, isCancelled: isCancelled)
  }
  if isCancelled() { throw ScanError.cancelled }

  let rawDevices: [RawScannedDevicePayload] = sortedIps.map { ip in
    let mdns = mdnsByIp[ip]
    let snmp = snmpByIp[ip]
    let rdns = rdnsByIp[ip]
    var methods: [String] = []
    if snmp != nil { methods.append("snmp") }
    if mdns != nil { methods.append("mdns") }
    if methods.isEmpty && tcpReachable.contains(ip) { methods.append("ping") }

    return RawScannedDevicePayload(
      ipAddress: ip,
      macAddress: snmp?.macAddress,
      hostname: snmp?.sysName ?? mdns?.hostname ?? rdns,
      instanceName: mdns?.instanceName,
      manufacturer: snmp?.manufacturer ?? mdns?.manufacturer,
      model: snmp?.model ?? mdns?.model,
      serial: snmp?.serial ?? mdns?.serial,
      sysDescr: snmp?.sysDescr,
      sysObjectId: snmp?.sysObjectId,
      sysLocation: snmp?.sysLocation,
      sysServices: snmp?.sysServices,
      mdnsServices: mdns?.services.isEmpty == false ? mdns?.services : nil,
      methods: methods
    )
  }

  let durationMs = max(1, Int(Date().timeIntervalSince(started) * 1000))
  emit("done", "Found \(rawDevices.count) device(s).", rawDevices.count)
  return ScanResponsePayload(subnets: subnets, durationMs: durationMs, rawDevices: rawDevices)
}

/* ----------------------------- mDNS / Bonjour (NWBrowser) ----------------------------- */

private struct DiscoveredEndpoint: Sendable {
  let serviceType: String
  let instanceName: String
  let endpoint: NWEndpoint
  let txt: [String: String]
}

private func discoverMdnsServices(
  waitMs: Int,
  isCancelled: @escaping @Sendable () -> Bool
) async -> [String: MdnsRecord] {
  let queue = DispatchQueue(label: "sh.nidus.networkscanner.mdns", qos: .userInitiated)
  let collected = LockedBox<[String: DiscoveredEndpoint]>([:])
  var browsers: [NWBrowser] = []

  for serviceType in mdnsServiceTypes {
    let params = NWParameters()
    params.includePeerToPeer = false
    let browser = NWBrowser(for: .bonjourWithTXTRecord(type: serviceType, domain: "local."), using: params)
    browser.browseResultsChangedHandler = { results, _ in
      for result in results {
        guard case .service(let name, _, _, _) = result.endpoint else { continue }
        var txt: [String: String] = [:]
        if case .bonjour(let txtRecord) = result.metadata {
          for (key, value) in txtRecord.dictionary {
            let cleanKey = key.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let cleanVal = value.trimmingCharacters(in: .whitespacesAndNewlines)
            if !cleanKey.isEmpty && !cleanVal.isEmpty {
              txt[cleanKey] = cleanVal
            }
          }
        }
        let key = "\(serviceType)|\(name)"
        collected.withLock { map in
          map[key] = DiscoveredEndpoint(serviceType: serviceType, instanceName: name, endpoint: result.endpoint, txt: txt)
        }
      }
    }
    browser.start(queue: queue)
    browsers.append(browser)
  }

  let deadline = Date().addingTimeInterval(Double(waitMs) / 1000.0)
  while Date() < deadline && !isCancelled() {
    try? await Task.sleep(nanoseconds: 100_000_000)
  }
  for browser in browsers {
    browser.cancel()
  }
  if isCancelled() { return [:] }

  let endpoints = Array(collected.withLock { $0.values })
  if endpoints.isEmpty { return [:] }

  let resolvedBox = LockedBox<[String: MdnsRecord]>([:])
  await withTaskGroup(of: Void.self) { group in
    for item in endpoints.prefix(64) {
      group.addTask {
        guard !isCancelled(), let ip = await resolveEndpointIpv4(item.endpoint, queue: queue, timeoutMs: 900) else { return }
        let mfg = item.txt["usb_mfg"] ?? item.txt["mfg"] ?? item.txt["manufacturer"]
        let model = item.txt["ty"] ?? item.txt["usb_mdl"] ?? item.txt["mdl"] ?? item.txt["product"] ?? item.txt["md"] ?? item.txt["am"]
        let serial = item.txt["sn"] ?? item.txt["serial"] ?? item.txt["serialnumber"]
        resolvedBox.withLock { map in
          var entry = map[ip] ?? MdnsRecord(
            ipAddress: ip,
            hostname: nil,
            instanceName: nil,
            manufacturer: nil,
            model: nil,
            serial: nil,
            services: []
          )
          if entry.instanceName == nil && !item.instanceName.isEmpty {
            entry.instanceName = item.instanceName
          }
          if entry.manufacturer == nil, let mfg { entry.manufacturer = mfg }
          if entry.model == nil, let model { entry.model = model }
          if entry.serial == nil, let serial { entry.serial = serial }
          if !entry.services.contains(item.serviceType) {
            entry.services.append(item.serviceType)
          }
          map[ip] = entry
        }
      }
    }
  }
  return resolvedBox.withLock { $0 }
}

private func resolveEndpointIpv4(_ endpoint: NWEndpoint, queue: DispatchQueue, timeoutMs: Int) async -> String? {
  await withCheckedContinuation { continuation in
    let settled = LockedBox<Bool>(false)
    let connection = NWConnection(to: endpoint, using: .tcp)

    @Sendable func finish(_ ip: String?) {
      let shouldResume = settled.withLock { done -> Bool in
        if done { return false }
        done = true
        return true
      }
      guard shouldResume else { return }
      connection.stateUpdateHandler = nil
      connection.cancel()
      continuation.resume(returning: ip)
    }

    connection.stateUpdateHandler = { state in
      switch state {
      case .ready:
        if let remote = connection.currentPath?.remoteEndpoint,
           case .hostPort(let host, _) = remote,
           case .ipv4(let addr) = host {
          let bytes = Array(addr.rawValue)
          if bytes.count == 4 {
            let ip = "\(bytes[0]).\(bytes[1]).\(bytes[2]).\(bytes[3])"
            finish(validUnicastIpv4(ip))
            return
          }
        }
        finish(nil)
      case .failed, .cancelled:
        finish(nil)
      default:
        break
      }
    }

    queue.asyncAfter(deadline: .now() + .milliseconds(timeoutMs)) {
      finish(nil)
    }
    connection.start(queue: queue)
  }
}

/* ----------------------------- TCP Reachability Probe ----------------------------- */

private func probeTcpSubnet(
  hosts: [String],
  concurrency: Int,
  timeoutMs: Int32,
  isCancelled: @escaping @Sendable () -> Bool
) async -> Set<String> {
  let cursor = LockedBox<Int>(0)
  let found = LockedBox<Set<String>>([])
  let workerCount = min(concurrency, hosts.count)

  await withTaskGroup(of: Void.self) { group in
    for _ in 0..<workerCount {
      group.addTask {
        while !isCancelled() {
          let idx = cursor.withLock { c -> Int? in
            if c >= hosts.count { return nil }
            let next = c
            c += 1
            return next
          }
          guard let idx else { break }
          let ip = hosts[idx]
          if probeTcpHost(ip: ip, port: 80, timeoutMs: timeoutMs) {
            found.withLock { _ = $0.insert(ip) }
          }
        }
      }
    }
  }
  return found.withLock { $0 }
}

private func probeTcpHost(ip: String, port: UInt16, timeoutMs: Int32) -> Bool {
  let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
  guard fd >= 0 else { return false }
  defer { Darwin.close(fd) }

  let flags = fcntl(fd, F_GETFL, 0)
  if flags >= 0 {
    _ = fcntl(fd, F_SETFL, flags | O_NONBLOCK)
  }

  var addr = sockaddr_in()
  addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
  addr.sin_family = sa_family_t(AF_INET)
  addr.sin_port = port.bigEndian
  guard inet_pton(AF_INET, ip, &addr.sin_addr) == 1 else { return false }

  let res = withUnsafePointer(to: &addr) { ptr in
    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
      Darwin.connect(fd, sa, socklen_t(MemoryLayout<sockaddr_in>.size))
    }
  }
  if res == 0 { return true }
  if errno == ECONNREFUSED { return true }
  if errno != EINPROGRESS { return false }

  var pfd = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
  let ready = Darwin.poll(&pfd, 1, timeoutMs)
  if ready <= 0 { return false }

  var soError: Int32 = 0
  var len = socklen_t(MemoryLayout<Int32>.size)
  if getsockopt(fd, SOL_SOCKET, SO_ERROR, &soError, &len) == 0 {
    // ECONNREFUSED still proves the host is up on the LAN.
    return soError == 0 || soError == ECONNREFUSED
  }
  return false
}

/* ----------------------------- Reverse DNS ----------------------------- */

private func resolveReverseDnsBatch(
  ips: [String],
  concurrency: Int,
  isCancelled: @escaping @Sendable () -> Bool
) async -> [String: String] {
  let cursor = LockedBox<Int>(0)
  let out = LockedBox<[String: String]>([:])
  let workerCount = min(concurrency, ips.count)

  await withTaskGroup(of: Void.self) { group in
    for _ in 0..<workerCount {
      group.addTask {
        while !isCancelled() {
          let idx = cursor.withLock { c -> Int? in
            if c >= ips.count { return nil }
            let next = c
            c += 1
            return next
          }
          guard let idx else { break }
          let ip = ips[idx]
          if let host = reverseDnsLookup(ip) {
            out.withLock { $0[ip] = host }
          }
        }
      }
    }
  }
  return out.withLock { $0 }
}

private func reverseDnsLookup(_ ip: String) -> String? {
  var addr = sockaddr_in()
  addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
  addr.sin_family = sa_family_t(AF_INET)
  guard inet_pton(AF_INET, ip, &addr.sin_addr) == 1 else { return nil }

  var hostBuf = [CChar](repeating: 0, count: Int(NI_MAXHOST))
  let status = withUnsafePointer(to: &addr) { ptr in
    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
      getnameinfo(sa, socklen_t(MemoryLayout<sockaddr_in>.size), &hostBuf, socklen_t(hostBuf.count), nil, 0, NI_NAMEREQD)
    }
  }
  guard status == 0 else { return nil }
  let nulIndex = hostBuf.firstIndex(of: 0) ?? hostBuf.endIndex
  let utf8Bytes = hostBuf[..<nulIndex].map { UInt8(bitPattern: $0) }
  let host = String(decoding: utf8Bytes, as: UTF8.self).trimmingCharacters(in: CharacterSet(charactersIn: ". \t\r\n"))
  return host.isEmpty || host == ip ? nil : host
}

/* ----------------------------- SNMP v1/v2c (ASN.1 BER over UDP) ----------------------------- */

private enum SnmpOid {
  static let sysDescr = "1.3.6.1.2.1.1.1.0"
  static let sysObjectId = "1.3.6.1.2.1.1.2.0"
  static let sysName = "1.3.6.1.2.1.1.5.0"
  static let sysLocation = "1.3.6.1.2.1.1.6.0"
  static let sysServices = "1.3.6.1.2.1.1.7.0"
  static let hrDeviceDescr1 = "1.3.6.1.2.1.25.3.2.1.3.1"
  static let prtGeneralPrinterName1 = "1.3.6.1.2.1.43.5.1.1.16.1"
  static let prtGeneralSerialNumber1 = "1.3.6.1.2.1.43.5.1.1.17.1"
  static let entPhysicalDescr1 = "1.3.6.1.2.1.47.1.1.1.1.2.1"
  static let entPhysicalSerialNumPrefix = "1.3.6.1.2.1.47.1.1.1.1.11"
  static let entPhysicalSerialNum1 = "1.3.6.1.2.1.47.1.1.1.1.11.1"
  static let entPhysicalMfgName1 = "1.3.6.1.2.1.47.1.1.1.1.12.1"
  static let entPhysicalModelName1 = "1.3.6.1.2.1.47.1.1.1.1.13.1"
  static let ifPhysAddressPrefix = "1.3.6.1.2.1.2.2.1.6"
}

private enum SnmpValue: Sendable {
  case null
  case integer(Int)
  case string(String, [UInt8])
  case oid(String)
}

private struct SnmpVarBind: Sendable {
  let oid: String
  let value: SnmpValue
}

private func berLength(_ len: Int) -> [UInt8] {
  if len < 0x80 { return [UInt8(len)] }
  var bytes: [UInt8] = []
  var n = len
  while n > 0 {
    bytes.insert(UInt8(n & 0xff), at: 0)
    n >>= 8
  }
  return [UInt8(0x80 | bytes.count)] + bytes
}

private func berTlv(_ tag: UInt8, _ content: [UInt8]) -> [UInt8] {
  [tag] + berLength(content.count) + content
}

private func berInt(_ value: Int) -> [UInt8] {
  if value == 0 { return berTlv(0x02, [0]) }
  var n = value
  var bytes: [UInt8] = []
  if n > 0 {
    while n > 0 {
      bytes.insert(UInt8(n & 0xff), at: 0)
      n >>= 8
    }
    if (bytes[0] & 0x80) != 0 { bytes.insert(0, at: 0) }
  } else {
    while n < -1 || (!bytes.isEmpty && (bytes[0] & 0x80) == 0) {
      bytes.insert(UInt8(n & 0xff), at: 0)
      n >>= 8
    }
  }
  return berTlv(0x02, bytes)
}

private func berString(_ text: String) -> [UInt8] {
  berTlv(0x04, Array(text.utf8))
}

private func berOid(_ oid: String) -> [UInt8] {
  let parts = oid.split(separator: ".").compactMap { Int($0) }
  guard parts.count >= 2 else { return berTlv(0x06, [0]) }
  var out: [UInt8] = [UInt8(parts[0] * 40 + parts[1])]
  for sub in parts.dropFirst(2) {
    if sub == 0 {
      out.append(0)
      continue
    }
    var val = sub
    var chunks: [UInt8] = []
    while val > 0 {
      chunks.insert(UInt8(val & 0x7f), at: 0)
      val >>= 7
    }
    for i in 0..<(chunks.count - 1) {
      out.append(chunks[i] | 0x80)
    }
    out.append(chunks[chunks.count - 1])
  }
  return berTlv(0x06, out)
}

private func buildSnmpPacket(version: Int, community: String, requestId: Int, isGetNext: Bool, oids: [String]) -> [UInt8] {
  var vbBytes: [UInt8] = []
  for oid in oids {
    vbBytes += berTlv(0x30, berOid(oid) + berTlv(0x05, []))
  }
  let pduTag: UInt8 = isGetNext ? 0xa1 : 0xa0
  let pdu = berTlv(pduTag, berInt(requestId) + berInt(0) + berInt(0) + berTlv(0x30, vbBytes))
  return berTlv(0x30, berInt(version) + berString(community) + pdu)
}

private struct BerNode {
  let tag: UInt8
  let content: ArraySlice<UInt8>
  let nextOffset: Int
}

private func readBerTlv(_ buf: [UInt8], _ offset: Int) -> BerNode? {
  guard offset + 2 <= buf.count else { return nil }
  let tag = buf[offset]
  var len = Int(buf[offset + 1])
  var pos = offset + 2
  if (len & 0x80) != 0 {
    let count = len & 0x7f
    guard count > 0, count <= 4, pos + count <= buf.count else { return nil }
    len = 0
    for i in 0..<count {
      len = (len << 8) | Int(buf[pos + i])
    }
    pos += count
  }
  guard pos + len <= buf.count else { return nil }
  return BerNode(tag: tag, content: buf[pos..<(pos + len)], nextOffset: pos + len)
}

private func readBerSequence(_ slice: ArraySlice<UInt8>) -> [BerNode]? {
  let arr = Array(slice)
  var items: [BerNode] = []
  var offset = 0
  while offset < arr.count {
    guard let node = readBerTlv(arr, offset) else { return nil }
    items.append(node)
    offset = node.nextOffset
  }
  return items
}

private func decodeBerInt(_ slice: ArraySlice<UInt8>, unsigned: Bool = false) -> Int {
  guard let first = slice.first else { return 0 }
  var value = (!unsigned && (first & 0x80) != 0) ? -1 : 0
  for b in slice {
    value = (value &* 256) &+ Int(b)
  }
  return value
}

private func decodeBerOid(_ slice: ArraySlice<UInt8>) -> String {
  let bytes = Array(slice)
  guard !bytes.isEmpty else { return "" }
  var out: [Int] = [Int(bytes[0]) / 40, Int(bytes[0]) % 40]
  var current = 0
  for b in bytes.dropFirst() {
    current = (current &* 128) &+ Int(b & 0x7f)
    if (b & 0x80) == 0 {
      out.append(current)
      current = 0
    }
  }
  return out.map(String.init).joined(separator: ".")
}

private func parseSnmpResponse(_ buf: [UInt8]) -> (requestId: Int, errorStatus: Int, varBinds: [SnmpVarBind])? {
  guard let outer = readBerTlv(buf, 0), outer.tag == 0x30,
        let top = readBerSequence(outer.content), top.count >= 3,
        top[2].tag == 0xa2,
        let pduParts = readBerSequence(top[2].content), pduParts.count >= 4,
        let vbNodes = readBerSequence(pduParts[3].content)
  else { return nil }
  let requestId = decodeBerInt(pduParts[0].content)
  let errorStatus = decodeBerInt(pduParts[1].content)
  var varBinds: [SnmpVarBind] = []
  for vb in vbNodes where vb.tag == 0x30 {
    guard let pair = readBerSequence(vb.content), pair.count >= 2, pair[0].tag == 0x06 else { continue }
    let oid = decodeBerOid(pair[0].content)
    let valNode = pair[1]
    let val: SnmpValue
    switch valNode.tag {
    case 0x02:
      val = .integer(decodeBerInt(valNode.content, unsigned: false))
    case 0x41, 0x42, 0x43, 0x46:
      val = .integer(decodeBerInt(valNode.content, unsigned: true))
    case 0x04:
      let raw = Array(valNode.content)
      let text = String(decoding: raw, as: UTF8.self).replacingOccurrences(of: "\0", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
      val = .string(text, raw)
    case 0x06:
      val = .oid(decodeBerOid(valNode.content))
    default:
      val = .null
    }
    varBinds.append(SnmpVarBind(oid: oid, value: val))
  }
  return (requestId, errorStatus, varBinds)
}

private let snmpRequestCounter = LockedBox<Int>(Int.random(in: 1000...500_000))

private func sendSnmpUdp(ip: String, port: Int, community: String, version: Int, isGetNext: Bool, oids: [String], timeoutMs: Int) -> [SnmpVarBind]? {
  let reqId = snmpRequestCounter.withLock { c -> Int in
    c = (c % 0x3fffffff) + 1
    return c
  }
  let packet = buildSnmpPacket(version: version, community: community, requestId: reqId, isGetNext: isGetNext, oids: oids)

  let fd = Darwin.socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)
  guard fd >= 0 else { return nil }
  defer { Darwin.close(fd) }

  var tv = timeval(tv_sec: timeoutMs / 1000, tv_usec: Int32((timeoutMs % 1000) * 1000))
  _ = setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))

  var addr = sockaddr_in()
  addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
  addr.sin_family = sa_family_t(AF_INET)
  addr.sin_port = UInt16(port).bigEndian
  guard inet_pton(AF_INET, ip, &addr.sin_addr) == 1 else { return nil }

  let sent = packet.withUnsafeBytes { rawBuf in
    withUnsafePointer(to: &addr) { addrPtr in
      addrPtr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
        Darwin.sendto(fd, rawBuf.baseAddress, rawBuf.count, 0, sa, socklen_t(MemoryLayout<sockaddr_in>.size))
      }
    }
  }
  guard sent == packet.count else { return nil }

  var recvBuf = [UInt8](repeating: 0, count: 4096)
  let n = Darwin.recv(fd, &recvBuf, recvBuf.count, 0)
  guard n > 0 else { return nil }
  guard let parsed = parseSnmpResponse(Array(recvBuf.prefix(n))), parsed.requestId == reqId else { return nil }
  if parsed.errorStatus != 0 && version == 0 {
    return []
  }
  return parsed.varBinds
}

private func printableSnmpString(_ val: SnmpValue?) -> String? {
  guard case .string(let text, _) = val else { return nil }
  let cleaned = text.unicodeScalars
    .map { $0.value < 0x20 || $0.value == 0x7f ? " " : String($0) }
    .joined()
    .split(whereSeparator: { $0.isWhitespace })
    .joined(separator: " ")
  return cleaned.isEmpty ? nil : cleaned
}

private func macFromSnmpValue(_ val: SnmpValue?) -> String? {
  guard case .string(_, let raw) = val, raw.count == 6 else { return nil }
  if raw.allSatisfy({ $0 == 0 }) || raw.allSatisfy({ $0 == 0xff }) { return nil }
  if (raw[0] & 1) == 1 { return nil } // multicast MAC
  return raw.map { String(format: "%02X", $0) }.joined(separator: ":")
}

private func querySnmpHost(ip: String, community: String, port: Int, timeoutMs: Int) -> SnmpRecord? {
  let baseOids = [SnmpOid.sysDescr, SnmpOid.sysObjectId, SnmpOid.sysName, SnmpOid.sysLocation, SnmpOid.sysServices]
  let extraOids = [
    SnmpOid.hrDeviceDescr1,
    SnmpOid.prtGeneralPrinterName1,
    SnmpOid.prtGeneralSerialNumber1,
    SnmpOid.entPhysicalDescr1,
    SnmpOid.entPhysicalSerialNum1,
    SnmpOid.entPhysicalMfgName1,
    SnmpOid.entPhysicalModelName1,
  ]

  var version = 1
  var baseVars = sendSnmpUdp(ip: ip, port: port, community: community, version: 1, isGetNext: false, oids: baseOids, timeoutMs: timeoutMs)
  if baseVars == nil {
    version = 0
    baseVars = sendSnmpUdp(
      ip: ip,
      port: port,
      community: community,
      version: 0,
      isGetNext: false,
      oids: [SnmpOid.sysDescr, SnmpOid.sysObjectId, SnmpOid.sysName],
      timeoutMs: timeoutMs
    )
  }
  guard let baseVars, !baseVars.isEmpty else { return nil }

  var byOid: [String: SnmpValue] = [:]
  for vb in baseVars { byOid[vb.oid] = vb.value }

  if version == 1 {
    if let extras = sendSnmpUdp(ip: ip, port: port, community: community, version: 1, isGetNext: false, oids: extraOids, timeoutMs: timeoutMs) {
      for vb in extras { byOid[vb.oid] = vb.value }
    }
  } else {
    for oid in [SnmpOid.sysLocation, SnmpOid.prtGeneralSerialNumber1, SnmpOid.hrDeviceDescr1] {
      if let single = sendSnmpUdp(ip: ip, port: port, community: community, version: 0, isGetNext: false, oids: [oid], timeoutMs: min(timeoutMs, 800)) {
        for vb in single { byOid[vb.oid] = vb.value }
      }
    }
  }

  var serial = printableSnmpString(byOid[SnmpOid.prtGeneralSerialNumber1]) ?? printableSnmpString(byOid[SnmpOid.entPhysicalSerialNum1])
  if serial == nil && version == 1 {
    if let walked = sendSnmpUdp(ip: ip, port: port, community: community, version: 1, isGetNext: true, oids: [SnmpOid.entPhysicalSerialNumPrefix], timeoutMs: min(timeoutMs, 800)),
       let first = walked.first,
       first.oid.hasPrefix("\(SnmpOid.entPhysicalSerialNumPrefix).") {
      serial = printableSnmpString(first.value)
    }
  }

  var macAddress: String?
  var ifOid = SnmpOid.ifPhysAddressPrefix
  for _ in 0..<4 where macAddress == nil {
    guard let nextIf = sendSnmpUdp(ip: ip, port: port, community: community, version: version, isGetNext: true, oids: [ifOid], timeoutMs: min(timeoutMs, 700)),
          let vb = nextIf.first,
          vb.oid.hasPrefix("\(SnmpOid.ifPhysAddressPrefix).")
    else { break }
    ifOid = vb.oid
    macAddress = macFromSnmpValue(vb.value)
  }

  let sysDescr = printableSnmpString(byOid[SnmpOid.sysDescr])
  var sysObjectId: String?
  if case .oid(let oid) = byOid[SnmpOid.sysObjectId] { sysObjectId = oid }
  let sysName = printableSnmpString(byOid[SnmpOid.sysName]) ?? printableSnmpString(byOid[SnmpOid.prtGeneralPrinterName1])
  let sysLocation = printableSnmpString(byOid[SnmpOid.sysLocation])
  var sysServices: Int?
  if case .integer(let svc) = byOid[SnmpOid.sysServices] { sysServices = svc }
  let manufacturer = printableSnmpString(byOid[SnmpOid.entPhysicalMfgName1])
  let model =
    printableSnmpString(byOid[SnmpOid.entPhysicalModelName1])
    ?? printableSnmpString(byOid[SnmpOid.hrDeviceDescr1])
    ?? printableSnmpString(byOid[SnmpOid.entPhysicalDescr1])

  return SnmpRecord(
    sysDescr: sysDescr,
    sysObjectId: sysObjectId,
    sysName: sysName,
    sysLocation: sysLocation,
    sysServices: sysServices,
    manufacturer: manufacturer,
    model: model,
    serial: serial,
    macAddress: macAddress
  )
}

private func querySnmpBatch(
  ips: [String],
  community: String,
  port: Int,
  timeoutMs: Int,
  concurrency: Int,
  isCancelled: @escaping @Sendable () -> Bool
) async -> [String: SnmpRecord] {
  let cursor = LockedBox<Int>(0)
  let results = LockedBox<[String: SnmpRecord]>([:])
  let workerCount = min(concurrency, ips.count)

  await withTaskGroup(of: Void.self) { group in
    for _ in 0..<workerCount {
      group.addTask {
        while !isCancelled() {
          let idx = cursor.withLock { c -> Int? in
            if c >= ips.count { return nil }
            let next = c
            c += 1
            return next
          }
          guard let idx else { break }
          let ip = ips[idx]
          if let info = querySnmpHost(ip: ip, community: community, port: port, timeoutMs: timeoutMs) {
            results.withLock { $0[ip] = info }
          }
        }
      }
    }
  }
  return results.withLock { $0 }
}
