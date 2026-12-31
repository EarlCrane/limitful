Pod::Spec.new do |s|
  s.name           = 'Charging'
  s.version        = '1.0.0'
  s.summary        = 'Runs Limitful while an iPhone charges'
  s.license        = 'MIT'
  s.author         = 'Limitful'
  s.homepage       = 'https://github.com/andreibondarev/limitful'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.source_files = '**/*.swift'
end
