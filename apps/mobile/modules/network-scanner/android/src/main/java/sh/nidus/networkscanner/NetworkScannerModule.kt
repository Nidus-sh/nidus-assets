package sh.nidus.networkscanner

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.ConnectException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * On-demand Wi-Fi LAN scanner for Android (mDNS via NsdManager, TCP reachability, SNMP v1/v2c, rDNS).
 * Does not read `/proc/net/arp` or `ip neigh` (blocked by SELinux on Android 10+); SNMP `ifPhysAddress`
 * recovers MAC addresses on SNMP-capable hardware.
 */
class NetworkScannerModule : Module() {
  private val active = AtomicBoolean(false)
  private val cancelled = AtomicBoolean(false)
  private val requestCounter = AtomicInteger((1000..500_000).random())

  override fun definition() = ModuleDefinition {
    Name("NetworkScanner")
    Events("onProgress")

    AsyncFunction("getNetworkInfo") { promise: Promise ->
      val ctx = appContext.reactContext
      val info = if (ctx != null) detectWifiInfo(ctx) else JSONObject().apply {
        put("onWifi", false)
        put("deviceName", Build.MODEL ?: "Android")
      }
      promise.resolve(info.toString())
    }

    Function("cancel") {
      if (!active.get()) return@Function false
      cancelled.set(true)
      true
    }

    AsyncFunction("scan") { optionsJson: String, promise: Promise ->
      if (!active.compareAndSet(false, true)) {
        promise.reject("SCAN_BUSY", "A network scan is already running on this device.", null)
        return@AsyncFunction
      }
      cancelled.set(false)
      val ctx = appContext.reactContext
      val worker = Executors.newSingleThreadExecutor()
      worker.execute {
        try {
          val result = runScan(ctx, optionsJson)
          promise.resolve(result.toString())
        } catch (err: CancelledException) {
          promise.reject("SCAN_CANCELLED", err.message ?: "Network scan cancelled.", err)
        } catch (err: Exception) {
          promise.reject("SCAN_FAILED", err.message ?: "Network scan failed.", err)
        } finally {
          active.set(false)
          cancelled.set(false)
          worker.shutdown()
        }
      }
    }
  }

  private class CancelledException(message: String) : Exception(message)

  private fun emitProgress(stage: String, message: String, found: Int? = null) {
    if (cancelled.get()) return
    val payload = mutableMapOf<String, Any>("stage" to stage, "message" to message)
    if (found != null) payload["found"] = found
    sendEvent("onProgress", payload)
  }

  private fun detectWifiInfo(ctx: Context): JSONObject {
    val out = JSONObject()
    out.put("deviceName", Build.MODEL ?: "Android")
    val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
    val network = cm?.activeNetwork
    val caps = if (network != null) cm.getNetworkCapabilities(network) else null
    val onWifi = caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true
    val links = if (network != null) cm.getLinkProperties(network) else null

    if (onWifi && links != null) {
      for (la in links.linkAddresses) {
        val addr = la.address
        if (addr is Inet4Address && !addr.isLoopbackAddress) {
          val ipStr = addr.hostAddress ?: continue
          val ipInt = ipv4ToInt(ipStr) ?: continue
          if (!isUnicastIpv4(ipInt)) continue
          val clampedPrefix = la.prefixLength.coerceIn(22, 32)
          val mask = if (clampedPrefix == 0) 0 else (-1 shl (32 - clampedPrefix))
          val networkInt = ipInt and mask
          out.put("onWifi", true)
          out.put("interfaceName", links.interfaceName ?: "wlan0")
          out.put("ipAddress", ipStr)
          out.put("subnet", "${intToIpv4(networkInt)}/$clampedPrefix")
          return out
        }
      }
    }
    out.put("onWifi", false)
    return out
  }

  private fun runScan(ctx: Context?, optionsJson: String): JSONObject {
    val started = System.currentTimeMillis()
    if (cancelled.get()) throw CancelledException("Network scan cancelled.")

    val opts = try { JSONObject(optionsJson) } catch (_: Exception) { JSONObject() }
    val enableMdns = opts.optBoolean("enableMdns", true)
    val enableSnmp = opts.optBoolean("enableSnmp", true)
    val enableTcpProbe = opts.optBoolean("enableTcpProbe", true)
    val enableReverseDns = opts.optBoolean("enableReverseDns", true)
    val snmpCommunity = opts.optString("snmpCommunity", "public").trim().ifEmpty { "public" }.take(128)
    val snmpPort = opts.optInt("snmpPort", 161).coerceIn(1, 65535)
    val snmpTimeoutMs = opts.optInt("snmpTimeoutMs", 1200).coerceIn(300, 5000)
    val mdnsWaitMs = opts.optInt("mdnsWaitMs", 3000).coerceIn(1000, 10000)
    val concurrency = opts.optInt("concurrency", 24).coerceIn(1, 48)

    val subnets = mutableListOf<String>()
    val reqSubnets = opts.optJSONArray("subnets")
    if (reqSubnets != null && reqSubnets.length() > 0) {
      val seen = HashSet<String>()
      for (i in 0 until reqSubnets.length()) {
        val raw = reqSubnets.optString(i, "").trim()
        if (raw.isEmpty()) continue
        val norm = normalizeSubnetCidr(raw)
          ?: throw IllegalArgumentException("Subnet \"$raw\" must be an IPv4 CIDR between /16 and /32.")
        if (seen.add(norm)) subnets.add(norm)
      }
      if (subnets.size > 16) throw IllegalArgumentException("Scan at most 16 subnets at a time.")
    } else if (ctx != null) {
      val wifi = detectWifiInfo(ctx)
      val detected = wifi.optString("subnet", "")
      if (detected.isNotEmpty()) subnets.add(detected)
    }

    val targetHosts = LinkedHashSet<String>()
    for (cidr in subnets) {
      targetHosts.addAll(expandCidrHosts(cidr, 1022))
    }
    emitProgress("init", "Scanning ${subnets.size} subnet(s) (${targetHosts.size} host addresses)…")
    if (cancelled.get()) throw CancelledException("Network scan cancelled.")

    val mdnsMap = ConcurrentHashMap<String, MdnsRecord>()
    val tcpReachable = ConcurrentHashMap.newKeySet<String>()

    if (enableMdns || enableTcpProbe) {
      val methods = listOfNotNull(if (enableMdns) "mDNS" else null, if (enableTcpProbe) "TCP" else null).joinToString(" and ")
      emitProgress("arp_mdns", "Discovering Wi-Fi devices via $methods…")
    }

    val stagePool = Executors.newFixedThreadPool(2)
    try {
      val futures = mutableListOf<Future<*>>()
      if (enableMdns && ctx != null) {
        futures.add(stagePool.submit { discoverMdns(ctx, mdnsWaitMs, mdnsMap) })
      }
      if (enableTcpProbe && targetHosts.isNotEmpty()) {
        futures.add(stagePool.submit { probeTcpHosts(targetHosts.toList(), (concurrency * 2).coerceAtMost(48), 250, tcpReachable) })
      }
      for (f in futures) f.get()
    } finally {
      stagePool.shutdownNow()
    }
    if (cancelled.get()) throw CancelledException("Network scan cancelled.")

    val snmpTargets = LinkedHashSet<String>()
    snmpTargets.addAll(mdnsMap.keys)
    snmpTargets.addAll(tcpReachable)
    if (!enableTcpProbe) snmpTargets.addAll(targetHosts)

    val snmpByIp = ConcurrentHashMap<String, SnmpRecord>()
    if (enableSnmp && snmpTargets.isNotEmpty()) {
      emitProgress("snmp", "Querying SNMP on ${snmpTargets.size} host(s)…", snmpTargets.size)
      querySnmpBatch(snmpTargets.toList(), snmpCommunity, snmpPort, snmpTimeoutMs, concurrency, snmpByIp)
    }
    if (cancelled.get()) throw CancelledException("Network scan cancelled.")

    val allIps = (mdnsMap.keys + snmpByIp.keys + tcpReachable).toSortedSet().toList()
    val rdnsByIp = ConcurrentHashMap<String, String>()
    if (enableReverseDns && allIps.isNotEmpty()) {
      emitProgress("rdns", "Resolving hostnames for ${allIps.size} device(s)…", allIps.size)
      resolveReverseDnsBatch(allIps, 16, rdnsByIp)
    }
    if (cancelled.get()) throw CancelledException("Network scan cancelled.")

    val rawDevices = JSONArray()
    for (ip in allIps) {
      val mdns = mdnsMap[ip]
      val snmp = snmpByIp[ip]
      val rdns = rdnsByIp[ip]
      val methods = JSONArray()
      if (snmp != null) methods.put("snmp")
      if (mdns != null) methods.put("mdns")
      if (methods.length() == 0 && tcpReachable.contains(ip)) methods.put("ping")

      val obj = JSONObject()
      obj.put("ipAddress", ip)
      if (snmp?.macAddress != null) obj.put("macAddress", snmp.macAddress)
      val hostname = snmp?.sysName ?: mdns?.hostname ?: rdns
      if (hostname != null) obj.put("hostname", hostname)
      if (mdns?.instanceName != null) obj.put("instanceName", mdns.instanceName)
      val mfg = snmp?.manufacturer ?: mdns?.manufacturer
      if (mfg != null) obj.put("manufacturer", mfg)
      val model = snmp?.model ?: mdns?.model
      if (model != null) obj.put("model", model)
      val serial = snmp?.serial ?: mdns?.serial
      if (serial != null) obj.put("serial", serial)
      if (snmp?.sysDescr != null) obj.put("sysDescr", snmp.sysDescr)
      if (snmp?.sysObjectId != null) obj.put("sysObjectId", snmp.sysObjectId)
      if (snmp?.sysLocation != null) obj.put("sysLocation", snmp.sysLocation)
      if (snmp?.sysServices != null) obj.put("sysServices", snmp.sysServices)
      if (mdns != null && mdns.services.isNotEmpty()) {
        val svcs = JSONArray()
        for (s in mdns.services) svcs.put(s)
        obj.put("mdnsServices", svcs)
      }
      obj.put("methods", methods)
      rawDevices.put(obj)
    }

    val durationMs = (System.currentTimeMillis() - started).coerceAtLeast(1)
    emitProgress("done", "Found ${rawDevices.length()} device(s).", rawDevices.length())

    return JSONObject().apply {
      val subArr = JSONArray()
      for (s in subnets) subArr.put(s)
      put("subnets", subArr)
      put("durationMs", durationMs)
      put("rawDevices", rawDevices)
    }
  }

  /* ----------------------------- mDNS (NsdManager) ----------------------------- */

  private data class MdnsRecord(
    val ipAddress: String,
    @Volatile var hostname: String? = null,
    @Volatile var instanceName: String? = null,
    @Volatile var manufacturer: String? = null,
    @Volatile var model: String? = null,
    @Volatile var serial: String? = null,
    val services: MutableSet<String> = ConcurrentHashMap.newKeySet(),
  )

  private fun discoverMdns(ctx: Context, waitMs: Int, out: ConcurrentHashMap<String, MdnsRecord>) {
    val nsd = ctx.getSystemService(Context.NSD_SERVICE) as? NsdManager ?: return
    val wifiMgr = ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
    val multicastLock = try {
      wifiMgr?.createMulticastLock("nidus-network-scanner")?.apply {
        setReferenceCounted(false)
        acquire()
      }
    } catch (_: Exception) {
      null
    }

    val listeners = mutableListOf<NsdManager.DiscoveryListener>()
    val resolveLock = Object()
    try {
      for (serviceType in MDNS_SERVICE_TYPES) {
        val listener = object : NsdManager.DiscoveryListener {
          override fun onStartDiscoveryFailed(type: String?, errorCode: Int) {}
          override fun onStopDiscoveryFailed(type: String?, errorCode: Int) {}
          override fun onDiscoveryStarted(type: String?) {}
          override fun onDiscoveryStopped(type: String?) {}
          override fun onServiceLost(serviceInfo: NsdServiceInfo?) {}
          override fun onServiceFound(serviceInfo: NsdServiceInfo) {
            if (cancelled.get()) return
            synchronized(resolveLock) {
              @Suppress("DEPRECATION")
              try {
                nsd.resolveService(serviceInfo, object : NsdManager.ResolveListener {
                  override fun onResolveFailed(info: NsdServiceInfo?, errorCode: Int) {}
                  override fun onServiceResolved(info: NsdServiceInfo) {
                    @Suppress("DEPRECATION")
                    val host = info.host
                    if (host !is Inet4Address) return
                    val ip = host.hostAddress ?: return
                    val ipInt = ipv4ToInt(ip) ?: return
                    if (!isUnicastIpv4(ipInt)) return

                    val txt = mutableMapOf<String, String>()
                    for ((k, v) in info.attributes) {
                      if (v == null) continue
                      val key = k.trim().lowercase()
                      val value = String(v, Charsets.UTF_8).trim()
                      if (key.isNotEmpty() && value.isNotEmpty()) txt[key] = value
                    }
                    val rec = out.computeIfAbsent(ip) { MdnsRecord(ipAddress = ip) }
                    if (rec.instanceName == null && !info.serviceName.isNullOrBlank()) {
                      rec.instanceName = info.serviceName.trim()
                    }
                    val mfg = txt["usb_mfg"] ?: txt["mfg"] ?: txt["manufacturer"]
                    val model = txt["ty"] ?: txt["usb_mdl"] ?: txt["mdl"] ?: txt["product"] ?: txt["md"] ?: txt["am"]
                    val serial = txt["sn"] ?: txt["serial"] ?: txt["serialnumber"]
                    if (rec.manufacturer == null && mfg != null) rec.manufacturer = mfg
                    if (rec.model == null && model != null) rec.model = model
                    if (rec.serial == null && serial != null) rec.serial = serial
                    rec.services.add(serviceType.removeSuffix("."))
                  }
                })
              } catch (_: Exception) {
              }
            }
          }
        }
        try {
          nsd.discoverServices(serviceType, NsdManager.PROTOCOL_DNS_SD, listener)
          listeners.add(listener)
        } catch (_: Exception) {
        }
      }

      val deadline = System.currentTimeMillis() + waitMs
      while (System.currentTimeMillis() < deadline && !cancelled.get()) {
        try { Thread.sleep(100) } catch (_: InterruptedException) { break }
      }
    } finally {
      for (listener in listeners) {
        try { nsd.stopServiceDiscovery(listener) } catch (_: Exception) {}
      }
      try {
        if (multicastLock?.isHeld == true) multicastLock.release()
      } catch (_: Exception) {
      }
    }
  }

  /* ----------------------------- TCP Reachability Probe ----------------------------- */

  private fun probeTcpHosts(hosts: List<String>, concurrency: Int, timeoutMs: Int, out: MutableSet<String>) {
    val pool = Executors.newFixedThreadPool(concurrency.coerceAtLeast(1))
    val cursor = AtomicInteger(0)
    try {
      val workers = (0 until concurrency.coerceAtMost(hosts.size)).map {
        pool.submit {
          while (!cancelled.get()) {
            val idx = cursor.getAndIncrement()
            if (idx >= hosts.size) break
            val ip = hosts[idx]
            try {
              Socket().use { sock ->
                sock.connect(InetSocketAddress(ip, 80), timeoutMs)
                out.add(ip)
              }
            } catch (_: ConnectException) {
              // ECONNREFUSED proves the host is up on the LAN.
              out.add(ip)
            } catch (_: Exception) {
            }
          }
        }
      }
      for (w in workers) w.get()
    } finally {
      pool.shutdownNow()
    }
  }

  /* ----------------------------- Reverse DNS ----------------------------- */

  private fun resolveReverseDnsBatch(ips: List<String>, concurrency: Int, out: ConcurrentHashMap<String, String>) {
    val pool = Executors.newFixedThreadPool(concurrency.coerceAtLeast(1))
    val cursor = AtomicInteger(0)
    try {
      val workers = (0 until concurrency.coerceAtMost(ips.size)).map {
        pool.submit {
          while (!cancelled.get()) {
            val idx = cursor.getAndIncrement()
            if (idx >= ips.size) break
            val ip = ips[idx]
            try {
              val host = InetAddress.getByName(ip).canonicalHostName.trim().removeSuffix(".")
              if (host.isNotEmpty() && host != ip) out[ip] = host
            } catch (_: Exception) {
            }
          }
        }
      }
      for (w in workers) w.get()
    } finally {
      pool.shutdownNow()
    }
  }

  /* ----------------------------- SNMP v1/v2c (ASN.1 BER over UDP) ----------------------------- */

  private sealed class SnmpVal {
    data object Null : SnmpVal()
    data class IntVal(val value: Int) : SnmpVal()
    data class StrVal(val value: String, val raw: ByteArray) : SnmpVal()
    data class OidVal(val value: String) : SnmpVal()
  }

  private data class SnmpVarBind(val oid: String, val value: SnmpVal)

  private data class SnmpRecord(
    val sysDescr: String?,
    val sysObjectId: String?,
    val sysName: String?,
    val sysLocation: String?,
    val sysServices: Int?,
    val manufacturer: String?,
    val model: String?,
    val serial: String?,
    val macAddress: String?,
  )

  private fun querySnmpBatch(
    ips: List<String>,
    community: String,
    port: Int,
    timeoutMs: Int,
    concurrency: Int,
    out: ConcurrentHashMap<String, SnmpRecord>,
  ) {
    val pool = Executors.newFixedThreadPool(concurrency.coerceAtLeast(1))
    val cursor = AtomicInteger(0)
    try {
      val workers = (0 until concurrency.coerceAtMost(ips.size)).map {
        pool.submit {
          while (!cancelled.get()) {
            val idx = cursor.getAndIncrement()
            if (idx >= ips.size) break
            val ip = ips[idx]
            val rec = querySnmpHost(ip, community, port, timeoutMs)
            if (rec != null) out[ip] = rec
          }
        }
      }
      for (w in workers) w.get()
    } finally {
      pool.shutdownNow()
    }
  }

  private fun querySnmpHost(ip: String, community: String, port: Int, timeoutMs: Int): SnmpRecord? {
    val baseOids = listOf(OID_SYS_DESCR, OID_SYS_OBJECT_ID, OID_SYS_NAME, OID_SYS_LOCATION, OID_SYS_SERVICES)
    val extraOids = listOf(
      OID_HR_DEVICE_DESCR_1,
      OID_PRT_PRINTER_NAME_1,
      OID_PRT_SERIAL_1,
      OID_ENT_DESCR_1,
      OID_ENT_SERIAL_1,
      OID_ENT_MFG_1,
      OID_ENT_MODEL_1,
    )

    var version = 1
    var baseVars = sendSnmpUdp(ip, port, community, 1, false, baseOids, timeoutMs)
    if (baseVars == null) {
      version = 0
      baseVars = sendSnmpUdp(ip, port, community, 0, false, listOf(OID_SYS_DESCR, OID_SYS_OBJECT_ID, OID_SYS_NAME), timeoutMs)
    }
    if (baseVars == null || baseVars.isEmpty()) return null

    val byOid = HashMap<String, SnmpVal>()
    for (vb in baseVars) byOid[vb.oid] = vb.value

    if (version == 1) {
      sendSnmpUdp(ip, port, community, 1, false, extraOids, timeoutMs)?.forEach { byOid[it.oid] = it.value }
    } else {
      for (oid in listOf(OID_SYS_LOCATION, OID_PRT_SERIAL_1, OID_HR_DEVICE_DESCR_1)) {
        sendSnmpUdp(ip, port, community, 0, false, listOf(oid), timeoutMs.coerceAtMost(800))?.forEach { byOid[it.oid] = it.value }
      }
    }

    var serial = printableString(byOid[OID_PRT_SERIAL_1]) ?: printableString(byOid[OID_ENT_SERIAL_1])
    if (serial == null && version == 1) {
      val walked = sendSnmpUdp(ip, port, community, 1, true, listOf(OID_ENT_SERIAL_PREFIX), timeoutMs.coerceAtMost(800))
      val first = walked?.firstOrNull()
      if (first != null && first.oid.startsWith("$OID_ENT_SERIAL_PREFIX.")) {
        serial = printableString(first.value)
      }
    }

    var macAddress: String? = null
    var ifOid = OID_IF_PHYS_ADDRESS_PREFIX
    for (step in 0 until 4) {
      if (macAddress != null) break
      val nextIf = sendSnmpUdp(ip, port, community, version, true, listOf(ifOid), timeoutMs.coerceAtMost(700))
      val vb = nextIf?.firstOrNull() ?: break
      if (!vb.oid.startsWith("$OID_IF_PHYS_ADDRESS_PREFIX.")) break
      ifOid = vb.oid
      macAddress = macFromVal(vb.value)
    }

    val sysDescr = printableString(byOid[OID_SYS_DESCR])
    val sysObjectId = (byOid[OID_SYS_OBJECT_ID] as? SnmpVal.OidVal)?.value
    val sysName = printableString(byOid[OID_SYS_NAME]) ?: printableString(byOid[OID_PRT_PRINTER_NAME_1])
    val sysLocation = printableString(byOid[OID_SYS_LOCATION])
    val sysServices = (byOid[OID_SYS_SERVICES] as? SnmpVal.IntVal)?.value
    val manufacturer = printableString(byOid[OID_ENT_MFG_1])
    val model = printableString(byOid[OID_ENT_MODEL_1])
      ?: printableString(byOid[OID_HR_DEVICE_DESCR_1])
      ?: printableString(byOid[OID_ENT_DESCR_1])

    return SnmpRecord(sysDescr, sysObjectId, sysName, sysLocation, sysServices, manufacturer, model, serial, macAddress)
  }

  private fun sendSnmpUdp(
    ip: String,
    port: Int,
    community: String,
    version: Int,
    isGetNext: Boolean,
    oids: List<String>,
    timeoutMs: Int,
  ): List<SnmpVarBind>? {
    val reqId = requestCounter.updateAndGet { (it % 0x3fffffff) + 1 }
    val packetBytes = buildSnmpPacket(version, community, reqId, isGetNext, oids)
    return try {
      DatagramSocket().use { sock ->
        sock.soTimeout = timeoutMs
        val target = InetAddress.getByName(ip)
        sock.send(DatagramPacket(packetBytes, packetBytes.size, target, port))
        val recv = ByteArray(4096)
        val resp = DatagramPacket(recv, recv.size)
        sock.receive(resp)
        val parsed = parseSnmpResponse(recv.copyOf(resp.length)) ?: return null
        if (parsed.first != reqId) return null
        if (parsed.second != 0 && version == 0) return emptyList()
        parsed.third
      }
    } catch (_: Exception) {
      null
    }
  }

  companion object {
    private val MDNS_SERVICE_TYPES = listOf(
      "_ipp._tcp.",
      "_ipps._tcp.",
      "_printer._tcp.",
      "_pdl-datastream._tcp.",
      "_http._tcp.",
      "_https._tcp.",
      "_smb._tcp.",
      "_ssh._tcp.",
      "_airplay._tcp.",
      "_googlecast._tcp.",
      "_hap._tcp.",
      "_axis-video._tcp.",
      "_rtsp._tcp.",
    )

    private const val OID_SYS_DESCR = "1.3.6.1.2.1.1.1.0"
    private const val OID_SYS_OBJECT_ID = "1.3.6.1.2.1.1.2.0"
    private const val OID_SYS_NAME = "1.3.6.1.2.1.1.5.0"
    private const val OID_SYS_LOCATION = "1.3.6.1.2.1.1.6.0"
    private const val OID_SYS_SERVICES = "1.3.6.1.2.1.1.7.0"
    private const val OID_HR_DEVICE_DESCR_1 = "1.3.6.1.2.1.25.3.2.1.3.1"
    private const val OID_PRT_PRINTER_NAME_1 = "1.3.6.1.2.1.43.5.1.1.16.1"
    private const val OID_PRT_SERIAL_1 = "1.3.6.1.2.1.43.5.1.1.17.1"
    private const val OID_ENT_DESCR_1 = "1.3.6.1.2.1.47.1.1.1.1.2.1"
    private const val OID_ENT_SERIAL_PREFIX = "1.3.6.1.2.1.47.1.1.1.1.11"
    private const val OID_ENT_SERIAL_1 = "1.3.6.1.2.1.47.1.1.1.1.11.1"
    private const val OID_ENT_MFG_1 = "1.3.6.1.2.1.47.1.1.1.1.12.1"
    private const val OID_ENT_MODEL_1 = "1.3.6.1.2.1.47.1.1.1.1.13.1"
    private const val OID_IF_PHYS_ADDRESS_PREFIX = "1.3.6.1.2.1.2.2.1.6"

    private fun ipv4ToInt(ip: String): Int? {
      val parts = ip.split(".")
      if (parts.size != 4) return null
      var out = 0
      for (p in parts) {
        val v = p.toIntOrNull() ?: return null
        if (v < 0 || v > 255) return null
        out = (out shl 8) or v
      }
      return out
    }

    private fun intToIpv4(value: Int): String =
      "${(value ushr 24) and 255}.${(value ushr 16) and 255}.${(value ushr 8) and 255}.${value and 255}"

    private fun isUnicastIpv4(value: Int): Boolean {
      val first = (value ushr 24) and 255
      return first != 0 && first != 127 && first < 224
    }

    private fun normalizeSubnetCidr(raw: String): String? {
      val parts = raw.split("/")
      if (parts.size != 2) return null
      val ip = ipv4ToInt(parts[0]) ?: return null
      val prefix = parts[1].toIntOrNull() ?: return null
      if (prefix < 16 || prefix > 32) return null
      val mask = if (prefix == 0) 0 else (-1 shl (32 - prefix))
      return "${intToIpv4(ip and mask)}/$prefix"
    }

    private fun expandCidrHosts(cidr: String, cap: Int): List<String> {
      val parts = cidr.split("/")
      val ip = ipv4ToInt(parts[0]) ?: return emptyList()
      val prefix = parts[1].toIntOrNull() ?: return emptyList()
      if (prefix == 32) return if (isUnicastIpv4(ip)) listOf(intToIpv4(ip)) else emptyList()
      val hostBits = 32 - prefix
      val mask = (-1 shl hostBits)
      val net = (ip and mask).toLong() and 0xffffffffL
      val total = 1L shl hostBits
      val start = if (prefix == 31) net else net + 1
      val end = if (prefix == 31) net + 1 else net + total - 2
      val out = ArrayList<String>()
      var addr = start
      while (addr <= end && out.size < cap) {
        val v = addr.toInt()
        if (isUnicastIpv4(v)) out.add(intToIpv4(v))
        addr++
      }
      return out
    }

    private fun berTlv(tag: Int, content: ByteArray): ByteArray {
      val out = ByteArrayOutputStream()
      out.write(tag)
      val len = content.size
      if (len < 0x80) {
        out.write(len)
      } else {
        val lenBytes = ArrayList<Int>()
        var n = len
        while (n > 0) {
          lenBytes.add(0, n and 0xff)
          n = n ushr 8
        }
        out.write(0x80 or lenBytes.size)
        for (b in lenBytes) out.write(b)
      }
      out.write(content)
      return out.toByteArray()
    }

    private fun berInt(value: Int): ByteArray {
      if (value == 0) return berTlv(0x02, byteArrayOf(0))
      val bytes = ArrayList<Byte>()
      var n = value
      if (n > 0) {
        while (n > 0) {
          bytes.add(0, (n and 0xff).toByte())
          n = n ushr 8
        }
        if ((bytes[0].toInt() and 0x80) != 0) bytes.add(0, 0)
      } else {
        while (n < -1 || (bytes.isNotEmpty() && (bytes[0].toInt() and 0x80) == 0)) {
          bytes.add(0, (n and 0xff).toByte())
          n = n shr 8
        }
      }
      return berTlv(0x02, bytes.toByteArray())
    }

    private fun berOid(oid: String): ByteArray {
      val parts = oid.split(".").mapNotNull { it.toIntOrNull() }
      if (parts.size < 2) return berTlv(0x06, byteArrayOf(0))
      val out = ByteArrayOutputStream()
      out.write(parts[0] * 40 + parts[1])
      for (i in 2 until parts.size) {
        var sub = parts[i]
        if (sub == 0) {
          out.write(0)
          continue
        }
        val chunks = ArrayList<Int>()
        while (sub > 0) {
          chunks.add(0, sub and 0x7f)
          sub = sub ushr 7
        }
        for (j in 0 until chunks.size - 1) out.write(chunks[j] or 0x80)
        out.write(chunks.last())
      }
      return berTlv(0x06, out.toByteArray())
    }

    private fun buildSnmpPacket(version: Int, community: String, requestId: Int, isGetNext: Boolean, oids: List<String>): ByteArray {
      val vbs = ByteArrayOutputStream()
      for (oid in oids) {
        val pair = ByteArrayOutputStream()
        pair.write(berOid(oid))
        pair.write(berTlv(0x05, ByteArray(0)))
        vbs.write(berTlv(0x30, pair.toByteArray()))
      }
      val pduBody = ByteArrayOutputStream()
      pduBody.write(berInt(requestId))
      pduBody.write(berInt(0))
      pduBody.write(berInt(0))
      pduBody.write(berTlv(0x30, vbs.toByteArray()))
      val msg = ByteArrayOutputStream()
      msg.write(berInt(version))
      msg.write(berTlv(0x04, community.toByteArray(Charsets.UTF_8)))
      msg.write(berTlv(if (isGetNext) 0xa1 else 0xa0, pduBody.toByteArray()))
      return berTlv(0x30, msg.toByteArray())
    }

    private data class BerNode(val tag: Int, val content: ByteArray, val nextOffset: Int)

    private fun readTlv(buf: ByteArray, offset: Int): BerNode? {
      if (offset + 2 > buf.size) return null
      val tag = buf[offset].toInt() and 0xff
      var len = buf[offset + 1].toInt() and 0xff
      var pos = offset + 2
      if ((len and 0x80) != 0) {
        val count = len and 0x7f
        if (count == 0 || count > 4 || pos + count > buf.size) return null
        len = 0
        for (i in 0 until count) len = (len shl 8) or (buf[pos + i].toInt() and 0xff)
        pos += count
      }
      if (pos + len > buf.size) return null
      return BerNode(tag, buf.copyOfRange(pos, pos + len), pos + len)
    }

    private fun readSeq(buf: ByteArray): List<BerNode>? {
      val items = ArrayList<BerNode>()
      var offset = 0
      while (offset < buf.size) {
        val node = readTlv(buf, offset) ?: return null
        items.add(node)
        offset = node.nextOffset
      }
      return items
    }

    private fun decodeInt(bytes: ByteArray, unsigned: Boolean = false): Int {
      if (bytes.isEmpty()) return 0
      var value = if (!unsigned && (bytes[0].toInt() and 0x80) != 0) -1 else 0
      for (b in bytes) value = (value * 256) + (b.toInt() and 0xff)
      return value
    }

    private fun decodeOid(bytes: ByteArray): String {
      if (bytes.isEmpty()) return ""
      val first = bytes[0].toInt() and 0xff
      val out = ArrayList<Int>()
      out.add(first / 40)
      out.add(first % 40)
      var current = 0
      for (i in 1 until bytes.size) {
        val b = bytes[i].toInt() and 0xff
        current = current * 128 + (b and 0x7f)
        if ((b and 0x80) == 0) {
          out.add(current)
          current = 0
        }
      }
      return out.joinToString(".")
    }

    private fun parseSnmpResponse(buf: ByteArray): Triple<Int, Int, List<SnmpVarBind>>? {
      val outer = readTlv(buf, 0) ?: return null
      if (outer.tag != 0x30) return null
      val top = readSeq(outer.content) ?: return null
      if (top.size < 3 || top[2].tag != 0xa2) return null
      val pduParts = readSeq(top[2].content) ?: return null
      if (pduParts.size < 4) return null
      val requestId = decodeInt(pduParts[0].content)
      val errorStatus = decodeInt(pduParts[1].content)
      val vbNodes = readSeq(pduParts[3].content) ?: return null
      val vbs = ArrayList<SnmpVarBind>()
      for (vb in vbNodes) {
        if (vb.tag != 0x30) continue
        val pair = readSeq(vb.content) ?: continue
        if (pair.size < 2 || pair[0].tag != 0x06) continue
        val oid = decodeOid(pair[0].content)
        val vn = pair[1]
        val value = when (vn.tag) {
          0x02 -> SnmpVal.IntVal(decodeInt(vn.content, false))
          0x41, 0x42, 0x43, 0x46 -> SnmpVal.IntVal(decodeInt(vn.content, true))
          0x04 -> SnmpVal.StrVal(String(vn.content, Charsets.UTF_8).replace("\u0000", "").trim(), vn.content)
          0x06 -> SnmpVal.OidVal(decodeOid(vn.content))
          else -> SnmpVal.Null
        }
        vbs.add(SnmpVarBind(oid, value))
      }
      return Triple(requestId, errorStatus, vbs)
    }

    private fun printableString(v: SnmpVal?): String? {
      val str = (v as? SnmpVal.StrVal)?.value ?: return null
      val cleaned = str.replace(Regex("[\\x00-\\x1f\\x7f]+"), " ").replace(Regex("\\s+"), " ").trim()
      return cleaned.ifEmpty { null }
    }

    private fun macFromVal(v: SnmpVal?): String? {
      val raw = (v as? SnmpVal.StrVal)?.raw ?: return null
      if (raw.size != 6) return null
      if (raw.all { it.toInt() == 0 } || raw.all { (it.toInt() and 0xff) == 0xff }) return null
      if ((raw[0].toInt() and 1) == 1) return null
      return raw.joinToString(":") { "%02X".format(it.toInt() and 0xff) }
    }
  }
}
