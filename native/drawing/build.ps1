param(
  [Parameter(Mandatory = $true)][string] $Library,
  [Parameter(Mandatory = $true)][string] $Compiler
)
$ErrorActionPreference = 'Stop'
$tool = $PSScriptRoot
$lib = (Get-Item -LiteralPath $Library -ErrorAction Stop).FullName
$compiler = (Get-Item -LiteralPath $Compiler -ErrorAction Stop).FullName
if ([IO.Path]::GetFileName($lib) -ine 'ACadSharp.dll' -or [IO.Path]::GetFileName($compiler) -ine 'csc.exe') {
  throw 'Expected ACadSharp.dll and the Roslyn csc.exe compiler.'
}
$output = Join-Path $tool 'bin'
if (!(Test-Path -LiteralPath $output)) { [void][IO.Directory]::CreateDirectory($output) }
if ((Get-Item -LiteralPath $output).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Choose a local output folder.' }
function Get-RuntimeFolder([string] $Name) {
  $version = Get-ChildItem -LiteralPath (Join-Path (Split-Path -Path (Get-Command dotnet.exe).Source) "shared\$Name") -Directory |
    Where-Object { $_.Name -match '^8\.0\.\d+$' } |
    Sort-Object { [version]$_.Name } -Descending |
    Select-Object -First 1
  if (-not $version) { throw "Missing .NET 8 runtime: $Name" }
  return $version.FullName
}
$core = Get-RuntimeFolder 'Microsoft.NETCore.App'
$desktop = Get-RuntimeFolder 'Microsoft.WindowsDesktop.App'
$refs = 'System.Private.CoreLib', 'System.Runtime', 'System.Text.Encoding.CodePages', 'System.Text.Json',
  'System.Collections', 'System.Collections.NonGeneric', 'System.Linq', 'System.Console', 'System.Security.Cryptography',
  'System.Runtime.InteropServices', 'System.Text.Encoding.Extensions', 'System.Memory', 'System.Runtime.Extensions',
  'System.Numerics.Vectors', 'System.ObjectModel', 'netstandard', 'System.Drawing.Primitives', 'System.Text.RegularExpressions',
  'System.IO.Compression', 'System.Private.Xml', 'System.Xml.ReaderWriter', 'System.Xml.XmlDocument', 'System.Globalization' |
  ForEach-Object { "/reference:$core\$_.dll" }
$refs += 'System.Drawing.Common', 'System.Windows.Extensions', 'Microsoft.Win32.SystemEvents' |
  ForEach-Object { "/reference:$desktop\$_.dll" }
& $compiler /nologo /nostdlib /noconfig /platform:x64 /langversion:latest /optimize+ /deterministic+ /target:exe /codepage:65001 $refs "/reference:$lib" "/out:$output\DwgQuery.dll" "$tool\DwgQuery.cs" "$tool\DwgPreview.cs" "$tool\DwgTakeoff.cs"
if ($LASTEXITCODE -ne 0) { throw 'Compilation failed.' }
Copy-Item -LiteralPath $lib -Destination (Join-Path $output 'ACadSharp.dll') -Force
[IO.File]::WriteAllText((Join-Path $output 'DwgQuery.runtimeconfig.json'),
  '{"runtimeOptions":{"tfm":"net8.0","framework":{"name":"Microsoft.WindowsDesktop.App","version":"8.0.0"}}}',
  [Text.UTF8Encoding]::new($false))
