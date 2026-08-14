# Team web server: LAN access + shared data store - no Node.js required
param([int]$Port = 3847)

$Root = $PSScriptRoot
if (-not $Root) { $Root = Split-Path -Parent $MyInvocation.MyCommand.Path }

$ConfigDir = Join-Path $Root "data"
$ConfigPath = Join-Path $ConfigDir "config.json"
$MessagesPath = Join-Path $ConfigDir "messages.json"
$MetaPath = Join-Path $ConfigDir "meta.json"

function Get-AppConfig {
    if (Test-Path $ConfigPath) {
        try { return Get-Content $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch {}
    }
    return [PSCustomObject]@{ dataFolder = "" }
}

function Set-AppConfig($dataFolder) {
    if (-not (Test-Path $ConfigDir)) { New-Item -ItemType Directory -Path $ConfigDir -Force | Out-Null }
    $obj = [PSCustomObject]@{ dataFolder = [string]$dataFolder }
    $obj | ConvertTo-Json | Set-Content $ConfigPath -Encoding UTF8
    return $obj
}

function Get-DataFolder {
    $cfg = Get-AppConfig
    $p = [string]$cfg.dataFolder
    if ($p -and (Test-Path $p -PathType Container)) { return $p }
    return $null
}

function Read-SharedStore {
    $messages = @()
    $meta = $null
    if (Test-Path $MessagesPath) {
        try {
            $raw = Get-Content $MessagesPath -Raw -Encoding UTF8
            if ($raw) {
                $parsed = $raw | ConvertFrom-Json
                if ($parsed -is [System.Array]) { $messages = $parsed }
                elseif ($parsed) { $messages = @($parsed) }
            }
        } catch {}
    }
    if (Test-Path $MetaPath) {
        try { $meta = Get-Content $MetaPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch {}
    }
    return @{ messages = $messages; meta = $meta }
}

function Write-SharedStore($bodyObj) {
    if (-not (Test-Path $ConfigDir)) { New-Item -ItemType Directory -Path $ConfigDir -Force | Out-Null }
    if ($null -ne $bodyObj.messages) {
        $bodyObj.messages | ConvertTo-Json -Depth 12 -Compress | Set-Content $MessagesPath -Encoding UTF8
    }
    if ($null -ne $bodyObj.meta) {
        $bodyObj.meta | ConvertTo-Json -Depth 12 -Compress | Set-Content $MetaPath -Encoding UTF8
    }
}

function Clear-SharedStore {
    if (Test-Path $MessagesPath) { Remove-Item $MessagesPath -Force -ErrorAction SilentlyContinue }
    if (Test-Path $MetaPath) { Remove-Item $MetaPath -Force -ErrorAction SilentlyContinue }
}

function Get-CsvFileList($folder) {
    if (-not $folder) { return @() }
    $items = @()
    try {
        Get-ChildItem -Path $folder -Filter "*.csv" -File -Recurse -Depth 4 -ErrorAction SilentlyContinue | ForEach-Object {
            $items += [PSCustomObject]@{ name = $_.Name; fullPath = $_.FullName; size = $_.Length; modified = $_.LastWriteTimeUtc.ToString("o") }
        }
    } catch {}
    return $items
}

function Resolve-CsvInDataFolder($fileName) {
    $folder = Get-DataFolder
    if (-not $folder -or -not $fileName) { return $null }
    $safeName = [IO.Path]::GetFileName($fileName)
    if ($safeName -ne $fileName) { return $null }
    foreach ($item in (Get-CsvFileList $folder)) {
        if ($item.name -eq $safeName) { return $item.fullPath }
    }
    return $null
}

function Pick-DataFolder {
    Add-Type -AssemblyName System.Windows.Forms
    $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
    $dlg.Description = "Select folder containing inquiry CSV files"
    $current = Get-DataFolder
    if ($current) { $dlg.SelectedPath = $current }
    if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { return $dlg.SelectedPath }
    return $null
}

function Get-LocalIPv4 {
    $ips = @()
    try {
        Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | ForEach-Object {
            $ip = $_.IPAddress
            if ($ip -and $ip -notlike '127.*' -and $ip -notlike '169.254.*') { $ips += $ip }
        }
    } catch {
        try {
            [System.Net.Dns]::GetHostAddresses([System.Net.Dns]::GetHostName()) | ForEach-Object {
                if ($_.AddressFamily -eq 'InterNetwork' -and $_.ToString() -notlike '127.*') { $ips += $_.ToString() }
            }
        } catch {}
    }
    return ($ips | Select-Object -Unique)
}

function Send-Bytes($response, [byte[]]$bytes, [int]$code, [string]$contentType) {
    $response.StatusCode = $code
    $response.ContentType = $contentType
    $response.ContentLength64 = $bytes.Length
    $response.OutputStream.Write($bytes, 0, $bytes.Length)
    $response.Close()
}

function Send-Json($response, $obj, [int]$code) {
    $json = $obj | ConvertTo-Json -Depth 12 -Compress
    Send-Bytes $response ([Text.Encoding]::UTF8.GetBytes($json)) $code "application/json; charset=utf-8"
}

function Read-RequestBody($request) {
    if (-not $request.HasEntityBody) { return "" }
    $reader = New-Object IO.StreamReader($request.InputStream, $request.ContentEncoding)
    return $reader.ReadToEnd()
}

function Handle-Api($request, $response, $Port) {
    $path = $request.Url.LocalPath
    $method = $request.HttpMethod.ToUpper()

    if ($path -eq "/api/server-info" -and $method -eq "GET") {
        $lan = @(Get-LocalIPv4 | ForEach-Object { "http://$_`:$Port/" })
        Send-Json $response @{
            ok = $true
            local = "http://127.0.0.1:$Port/"
            lan = $lan
            hostname = [System.Net.Dns]::GetHostName()
            port = $Port
            sharedStore = $true
            messageCount = (Read-SharedStore).messages.Count
        } 200
        return $true
    }

    if ($path -eq "/api/store") {
        if ($method -eq "GET") {
            $store = Read-SharedStore
            Send-Json $response @{ ok = $true; messages = $store.messages; meta = $store.meta } 200
            return $true
        }
        if ($method -eq "POST") {
            try {
                $body = Read-RequestBody $request | ConvertFrom-Json
                Write-SharedStore $body
                Send-Json $response @{ ok = $true; messageCount = @($body.messages).Count } 200
            } catch {
                Send-Json $response @{ ok = $false; error = $_.Exception.Message } 400
            }
            return $true
        }
        if ($method -eq "DELETE") {
            Clear-SharedStore
            Send-Json $response @{ ok = $true } 200
            return $true
        }
    }

    if ($path -eq "/api/config") {
        if ($method -eq "GET") {
            $cfg = Get-AppConfig
            $folder = Get-DataFolder
            Send-Json $response @{
                dataFolder = [string]$cfg.dataFolder
                valid = [bool]$folder
                fileCount = (Get-CsvFileList $folder).Count
            } 200
            return $true
        }
        if ($method -eq "POST") {
            try {
                $body = Read-RequestBody $request | ConvertFrom-Json
                $pathVal = [string]$body.dataFolder
                if ($pathVal -and -not (Test-Path $pathVal -PathType Container)) {
                    Send-Json $response @{ ok = $false; error = "Folder not found" } 400
                    return $true
                }
                Set-AppConfig $pathVal | Out-Null
                Send-Json $response @{ ok = $true; dataFolder = $pathVal } 200
            } catch {
                Send-Json $response @{ ok = $false; error = $_.Exception.Message } 400
            }
            return $true
        }
    }

    if ($path -eq "/api/pick-folder" -and $method -eq "POST") {
        $picked = Pick-DataFolder
        if ($picked) {
            Set-AppConfig $picked | Out-Null
            Send-Json $response @{ ok = $true; dataFolder = $picked } 200
        } else {
            Send-Json $response @{ ok = $false; cancelled = $true } 200
        }
        return $true
    }

    if ($path -eq "/api/list-files" -and $method -eq "GET") {
        $folder = Get-DataFolder
        if (-not $folder) {
            Send-Json $response @{ ok = $false; error = "No data folder configured"; files = @() } 200
            return $true
        }
        $files = Get-CsvFileList $folder | ForEach-Object { @{ name = $_.name; size = $_.size; modified = $_.modified } }
        Send-Json $response @{ ok = $true; dataFolder = $folder; files = $files } 200
        return $true
    }

    if ($path.StartsWith("/api/read-file") -and $method -eq "GET") {
        $name = $request.QueryString["name"]
        $full = Resolve-CsvInDataFolder $name
        if (-not $full) {
            Send-Json $response @{ ok = $false; error = "File not found" } 404
            return $true
        }
        try {
            $bytes = [IO.File]::ReadAllBytes($full)
            Send-Bytes $response $bytes 200 "text/csv; charset=utf-8"
        } catch {
            Send-Json $response @{ ok = $false; error = $_.Exception.Message } 500
        }
        return $true
    }

    return $false
}

$bindUrls = @("http://127.0.0.1:$Port/")
foreach ($ip in (Get-LocalIPv4)) { $bindUrls += "http://${ip}:$Port/" }

$listener = New-Object System.Net.HttpListener
$bound = @()
foreach ($u in ($bindUrls | Select-Object -Unique)) {
    try {
        $listener.Prefixes.Add($u)
        $bound += $u
    } catch {
        Write-Host "  [skip] $u - $($_.Exception.Message)" -ForegroundColor DarkYellow
    }
}

if ($bound.Count -eq 0) {
    Write-Host "[ERROR] Cannot bind any URL on port $Port" -ForegroundColor Red
    Read-Host "Press Enter to exit"
    exit 1
}

try { $listener.Start() } catch {
    Write-Host "[ERROR] Cannot start server on port $Port" -ForegroundColor Red
    Write-Host $_.Exception.Message
    Read-Host "Press Enter to exit"
    exit 1
}

$cfg = Get-AppConfig
$store = Read-SharedStore
Write-Host ""
Write-Host "  =============================================" -ForegroundColor Green
Write-Host "  Inquiry Voice Analyzer - TEAM WEB EDITION" -ForegroundColor Green
Write-Host "  =============================================" -ForegroundColor Green
Write-Host ""
Write-Host "  Local:   http://127.0.0.1:$Port/" -ForegroundColor Cyan
foreach ($ip in (Get-LocalIPv4)) {
    Write-Host "  Team:    http://${ip}:$Port/" -ForegroundColor Yellow
}
Write-Host ""
Write-Host "  Shared index: $($store.messages.Count) messages (data/messages.json)"
if ($cfg.dataFolder) {
    Write-Host "  Data folder: $($cfg.dataFolder)" -ForegroundColor Cyan
} else {
    Write-Host "  Data folder: (set in Settings on web UI)" -ForegroundColor DarkYellow
}
Write-Host ""
Write-Host "  Share the Team URL with colleagues on same WiFi/LAN."
Write-Host "  Keep this window open. Close to stop."
Write-Host ""

Start-Process "http://127.0.0.1:$Port/"

$mime = @{
    '.html' = 'text/html; charset=utf-8'
    '.htm'  = 'text/html; charset=utf-8'
    '.js'   = 'application/javascript; charset=utf-8'
    '.css'  = 'text/css; charset=utf-8'
    '.json' = 'application/json; charset=utf-8'
    '.csv'  = 'text/csv; charset=utf-8'
    '.txt'  = 'text/plain; charset=utf-8'
}

while ($listener.IsListening) {
    try {
        $context = $listener.GetContext()
        $request = $context.Request
        $response = $context.Response

        if (Handle-Api $request $response $Port) { continue }

        $rel = [Uri]::UnescapeDataString($request.Url.LocalPath)
        if ($rel -eq '/' -or $rel -eq '') { $rel = '/index.html' }
        $rel = $rel.TrimStart('/').Replace('/', [IO.Path]::DirectorySeparatorChar)
        $filePath = Join-Path $Root $rel

        $fullRoot = [IO.Path]::GetFullPath($Root)
        $fullFile = [IO.Path]::GetFullPath($filePath)
        if (-not $fullFile.StartsWith($fullRoot)) {
            $response.StatusCode = 403
            $response.Close()
            continue
        }

        if (Test-Path $fullFile -PathType Leaf) {
            $bytes = [System.IO.File]::ReadAllBytes($fullFile)
            $ext = [IO.Path]::GetExtension($fullFile).ToLower()
            if ($mime.ContainsKey($ext)) { $response.ContentType = $mime[$ext] }
            $response.StatusCode = 200
            $response.ContentLength64 = $bytes.Length
            $response.OutputStream.Write($bytes, 0, $bytes.Length)
        } else {
            $response.StatusCode = 404
            $msg = [Text.Encoding]::UTF8.GetBytes('404')
            $response.OutputStream.Write($msg, 0, $msg.Length)
        }
        $response.Close()
    } catch {}
}
