Pod::Spec.new do |s|
  s.name           = 'NetworkScanner'
  s.version        = '1.0.0'
  s.summary        = 'On-demand Wi-Fi LAN discovery (mDNS, SNMP v1/v2c, TCP probe, rDNS) for Nidus.'
  s.description    = 'Discovers unmanaged LAN devices on the current Wi-Fi network without reading OS ARP tables.'
  s.author         = 'Nidus'
  s.homepage       = 'https://nidus.sh'
  s.license        = { :type => 'AGPL-3.0-or-later' }
  s.platforms      = { :ios => '27.0' }
  s.source         = { :git => '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'Network', 'Foundation'
  s.source_files   = '*.swift'
  s.pod_target_xcconfig = {
    'SWIFT_VERSION' => '6.0',
    'DEFINES_MODULE' => 'YES',
  }
end
