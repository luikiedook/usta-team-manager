param(
  [int]$Port = 5173
)

$ErrorActionPreference = "Stop"
$PublicDir = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot "public"))
$PublicDirPrefix = $PublicDir.TrimEnd("\") + "\"

if (-not (Test-Path $PublicDir)) {
  Write-Error "Could not find public directory at $PublicDir"
}

$MimeTypes = @{
  ".html" = "text/html; charset=utf-8"
  ".css"  = "text/css; charset=utf-8"
  ".js"   = "application/javascript; charset=utf-8"
  ".mjs"  = "application/javascript; charset=utf-8"
  ".json" = "application/json; charset=utf-8"
  ".svg"  = "image/svg+xml"
  ".png"  = "image/png"
  ".jpg"  = "image/jpeg"
  ".jpeg" = "image/jpeg"
  ".webp" = "image/webp"
  ".ico"  = "image/x-icon"
  ".txt"  = "text/plain; charset=utf-8"
  ".csv"  = "text/csv; charset=utf-8"
  ".ics"  = "text/calendar; charset=utf-8"
}

function Send-HttpResponse {
  param(
    [System.IO.Stream]$Stream,
    [int]$StatusCode,
    [string]$StatusText,
    [string]$ContentType,
    [byte[]]$Body,
    [bool]$HeadOnly = $false
  )
  $HeaderText = "HTTP/1.1 $StatusCode $StatusText`r`n" +
                "Content-Type: $ContentType`r`n" +
                "Content-Length: $($Body.Length)`r`n" +
                "Cache-Control: no-cache`r`n" +
                "Connection: close`r`n`r`n"
  $HeaderBytes = [System.Text.Encoding]::ASCII.GetBytes($HeaderText)
  $Stream.Write($HeaderBytes, 0, $HeaderBytes.Length)
  if (-not $HeadOnly -and $Body.Length -gt 0) {
    $Stream.Write($Body, 0, $Body.Length)
  }
  $Stream.Flush()
}

# Bind to 0.0.0.0 via TcpListener so both localhost and LAN IP (mobile phones) work without Admin rights
$Listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Any, $Port)
$Listener.Start()

$LanIps = @()
try {
  $LanIps = [System.Net.Dns]::GetHostAddresses([System.Net.Dns]::GetHostName()) |
    Where-Object {
      $_.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork -and
      -not $_.IPAddressToString.StartsWith("127.") -and
      -not $_.IPAddressToString.StartsWith("169.254.")
    } |
    ForEach-Object { $_.IPAddressToString }
} catch {}

Write-Host ""
Write-Host "CourtSide USTA running!" -ForegroundColor Green
Write-Host "  Local:  http://localhost:$Port/"
foreach ($ip in $LanIps) {
  Write-Host "  Phone:  http://${ip}:$Port/" -ForegroundColor Cyan
}
Write-Host "Serving $PublicDir (Press Ctrl+C to stop)"
Write-Host ""

try {
  while ($true) {
    if (-not $Listener.Pending()) {
      Start-Sleep -Milliseconds 25
      continue
    }

    $Client = $Listener.AcceptTcpClient()
    try {
      $Client.ReceiveTimeout = 3000
      $Client.SendTimeout = 5000
      $Stream = $Client.GetStream()

      # Read HTTP request headers
      $Buffer = New-Object byte[] 8192
      $Mem = New-Object System.IO.MemoryStream
      $HeaderDone = $false
      while ($Mem.Length -lt 32768) {
        $Read = $Stream.Read($Buffer, 0, $Buffer.Length)
        if ($Read -le 0) { break }
        $Mem.Write($Buffer, 0, $Read)
        $ReqSoFar = [System.Text.Encoding]::ASCII.GetString($Mem.ToArray())
        if ($ReqSoFar.Contains("`r`n`r`n")) {
          $HeaderDone = $true
          break
        }
      }

      if (-not $HeaderDone) { continue }

      $ReqText = [System.Text.Encoding]::ASCII.GetString($Mem.ToArray())
      $FirstLine = ($ReqText -split "`r`n", 2)[0]
      $Parts = $FirstLine -split " "
      if ($Parts.Length -lt 2) {
        Send-HttpResponse -Stream $Stream -StatusCode 400 -StatusText "Bad Request" -ContentType "text/plain; charset=utf-8" -Body ([System.Text.Encoding]::UTF8.GetBytes("Bad Request"))
        continue
      }

      $Method = $Parts[0].ToUpperInvariant()
      $RawUrl = $Parts[1]
      $PathOnly = ($RawUrl -split "\?", 2)[0]
      try {
        $PathOnly = [System.Uri]::UnescapeDataString($PathOnly)
      } catch {}

      $RelPath = $PathOnly.TrimStart("/")
      if ([string]::IsNullOrWhiteSpace($RelPath)) {
        $RelPath = "index.html"
      }

      $RelPath = $RelPath -replace "/", "\"
      $FullPath = [System.IO.Path]::GetFullPath((Join-Path $PublicDir $RelPath))

      if (-not $FullPath.StartsWith($PublicDirPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        Send-HttpResponse -Stream $Stream -StatusCode 403 -StatusText "Forbidden" -ContentType "text/plain; charset=utf-8" -Body ([System.Text.Encoding]::UTF8.GetBytes("Forbidden"))
        continue
      }

      if (-not (Test-Path $FullPath -PathType Leaf)) {
        # Return 404 for missing static assets (like favicon.ico), SPA fallback to index.html otherwise
        $ReqExt = [System.IO.Path]::GetExtension($FullPath)
        if (-not [string]::IsNullOrEmpty($ReqExt)) {
          Send-HttpResponse -Stream $Stream -StatusCode 404 -StatusText "Not Found" -ContentType "text/plain; charset=utf-8" -Body ([System.Text.Encoding]::UTF8.GetBytes("Not Found"))
          continue
        }
        $FullPath = Join-Path $PublicDir "index.html"
      }

      $Ext = [System.IO.Path]::GetExtension($FullPath).ToLowerInvariant()
      $ContentType = if ($MimeTypes.ContainsKey($Ext)) { $MimeTypes[$Ext] } else { "application/octet-stream" }
      $Bytes = [System.IO.File]::ReadAllBytes($FullPath)

      Send-HttpResponse -Stream $Stream -StatusCode 200 -StatusText "OK" -ContentType $ContentType -Body $Bytes -HeadOnly ($Method -eq "HEAD")
    }
    catch {
      # Ignore transient client disconnects
    }
    finally {
      $Client.Close()
    }
  }
}
finally {
  $Listener.Stop()
}
