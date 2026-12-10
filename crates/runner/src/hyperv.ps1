$ErrorActionPreference = 'Stop'
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
$vm = Get-VM -Name $request.name -ErrorAction SilentlyContinue
if ($vm -and ($vm.Notes -ne $request.owner -or ($request.id -and $vm.Id.ToString() -ne $request.id))) { throw 'VM ownership mismatch' }
switch ($request.action) {
    'inspect' { if ($vm) { @{native=$vm.Id.ToString()} | ConvertTo-Json -Compress } else { '{}' } }
    'create' {
        if (!$vm) {
            if (!(Test-Path -LiteralPath $request.disk)) { New-VHD -Path $request.disk -ParentPath $request.parent -Differencing | Out-Null }
            $vm = New-VM -Name $request.name -Generation 2 -VHDPath $request.disk -SwitchName $request.switch -MemoryStartupBytes ([int64]($request.size.memory_gib * 1GB))
            Set-VM -VM $vm -Notes $request.owner -ProcessorCount ([int][Math]::Ceiling($request.size.cpu))
        }
        if ($vm.State -eq 'Off') { Start-VM -VM $vm | Out-Null }
        @{state='ready';native=$vm.Id.ToString();node=$env:COMPUTERNAME} | ConvertTo-Json -Compress
    }
    'address' {
        $ip = @(Get-VMNetworkAdapter -VM $vm | ForEach-Object IPAddresses | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' } | Select-Object -First 1)
        if (!$ip.Count) { throw 'Guest address pending' }
        @{address=$ip[0]} | ConvertTo-Json -Compress
    }
    'pause' { if ($vm.State -eq 'Running') { Suspend-VM -VM $vm }; @{state='paused';native=$request.id} | ConvertTo-Json -Compress }
    'resume' { if ($vm.State -eq 'Paused') { Resume-VM -VM $vm }; @{state='running';native=$request.id} | ConvertTo-Json -Compress }
    'release' {
        if (!$request.id) { throw 'Missing original VM identity' }
        if ($vm) { if ($vm.State -ne 'Off') { Stop-VM -VM $vm -TurnOff -Force }; Remove-VM -VM $vm -Force }
        if (Get-VM -Id ([guid]$request.id) -ErrorAction SilentlyContinue) { throw 'Deletion unconfirmed' }
        if (Test-Path -LiteralPath $request.disk) { Remove-Item -LiteralPath $request.disk }
        @{state='deleted';native=$request.id} | ConvertTo-Json -Compress
    }
    default { throw 'Unsupported VM operation' }
}
