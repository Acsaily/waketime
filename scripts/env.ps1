# 点源使用：Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force; . .\scripts\env.ps1
# 沙箱只允许写工作区，所以 JDK / Android SDK / Gradle / npm 缓存全部放在 .toolchain 下

$root = $null
if ($PSScriptRoot) {
  $root = Split-Path -Parent $PSScriptRoot
} elseif ($MyInvocation.MyCommand.Path) {
  $root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
}
if (-not $root) { throw 'Run this script from the Waketime project.' }

$env:APP_ROOT         = $root
$workspaceTools = Join-Path (Split-Path -Parent (Split-Path -Parent $root)) 'tools/android'
$toolRoot = if ($env:PERSONAL_SERVER_TOOLCHAIN) { $env:PERSONAL_SERVER_TOOLCHAIN }
            elseif (Test-Path -LiteralPath (Join-Path $workspaceTools 'jdk21/bin/java.exe')) { $workspaceTools }
            else { Join-Path $root '.toolchain' }
$env:JAVA_HOME        = Join-Path $toolRoot 'jdk21'
$env:ANDROID_HOME     = Join-Path $toolRoot 'android-sdk'
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:GRADLE_USER_HOME = Join-Path $toolRoot 'gradle-home'
$env:GRADLE_DIST      = Join-Path $toolRoot 'gradle-8.14.3'
$env:npm_config_cache = Join-Path $toolRoot 'npm-cache'
$env:ANDROID_USER_HOME = Join-Path $toolRoot 'android-user-home'
$prefs = Join-Path $toolRoot 'prefs'
$env:JAVA_TOOL_OPTIONS = '"-Djava.util.prefs.userRoot=' + $prefs.Replace('\', '/') + '"'

# npm 走直连（沙箱里 curl/schannel 失败，Node 自带 TLS 正常）
$env:HTTP_PROXY = ''
$env:HTTPS_PROXY = ''
$env:http_proxy = ''
$env:https_proxy = ''

New-Item -ItemType Directory -Force -Path $env:npm_config_cache, $env:ANDROID_USER_HOME, $prefs, $env:GRADLE_USER_HOME | Out-Null

$env:Path = @(
  (Join-Path $env:JAVA_HOME 'bin'),
  (Join-Path $env:ANDROID_HOME 'platform-tools'),
  (Join-Path $env:ANDROID_HOME 'cmdline-tools\latest\bin'),
  (Join-Path $env:GRADLE_DIST 'bin'),
  $env:Path
) -join ';'
