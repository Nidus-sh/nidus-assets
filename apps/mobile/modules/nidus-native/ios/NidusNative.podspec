Pod::Spec.new do |s|
  s.name           = 'NidusNative'
  s.version        = '1.0.0'
  s.summary        = 'StoreKit 2 subscriptions and Swift Keychain session migration for Nidus.'
  s.description    = 'Handles StoreKit 2 in-app purchases and reads the legacy Swift app Keychain session item on iOS.'
  s.author         = 'Nidus'
  s.homepage       = 'https://nidus.sh'
  s.license        = { :type => 'AGPL-3.0-or-later' }
  s.platforms      = { :ios => '27.0' }
  s.source         = { :git => '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'StoreKit', 'Security'
  s.source_files   = '*.swift'
  s.pod_target_xcconfig = {
    'SWIFT_VERSION' => '6.0',
    'DEFINES_MODULE' => 'YES',
  }
end
