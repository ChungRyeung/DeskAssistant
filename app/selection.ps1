# 고른 글 가져오기 도우미. 표준 입력으로 'copy' 한 줄을 받으면:
#   앞 창이 터미널이면 Ctrl+C 를 보내지 않는다(실행 중인 명령이 끊긴다)
#   아니면 단축키의 Ctrl·Alt 가 떼어지길 잠깐 기다렸다가 Ctrl+C 를 보내고, 클립보드 번호가 바뀌는지 본다
# 출력: done<TAB>이전번호<TAB>이후번호<TAB>창제목<TAB>terminal|''
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class DeskSel {
  [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint procId);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
}
"@

$VK_SHIFT = 0x10; $VK_CONTROL = 0x11; $VK_MENU = 0x12; $VK_C = 0x43; $KEYUP = 2
$terminals = @('WindowsTerminal', 'cmd', 'powershell', 'pwsh', 'conhost', 'OpenConsole', 'wt', 'mintty', 'alacritty',
               'wezterm-gui', 'Hyper', 'Tabby', 'putty', 'kitty', 'ConEmu64', 'ConEmu')

function Test-Held([int]$vk) { return ([DeskSel]::GetAsyncKeyState($vk) -band 0x8000) -ne 0 }
function Send-Key([byte]$vk, [uint32]$flags) { [DeskSel]::keybd_event($vk, 0, $flags, [UIntPtr]::Zero) }

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Trim() -ne 'copy') { continue }

  $h = [DeskSel]::GetForegroundWindow()
  $sb = New-Object System.Text.StringBuilder 512
  [void][DeskSel]::GetWindowText($h, $sb, 512)
  $title = ($sb.ToString() -replace "[`t`r`n]", ' ')
  [uint32]$procId = 0
  [void][DeskSel]::GetWindowThreadProcessId($h, [ref]$procId)
  $procName = ''
  if ($procId) { $procName = (Get-Process -Id $procId).ProcessName }

  $before = [DeskSel]::GetClipboardSequenceNumber()
  if ($terminals -contains $procName) {
    [Console]::Out.WriteLine("done`t$before`t$before`t$title`tterminal")
    [Console]::Out.Flush()
    continue
  }

  # 단축키를 누른 손이 떨어질 때까지 최대 0.5초 기다린다. Alt 가 눌린 채 C 를 보내면 Ctrl+Alt+C 가 된다
  for ($i = 0; $i -lt 25; $i++) {
    if (-not ((Test-Held $VK_MENU) -or (Test-Held $VK_SHIFT))) { break }
    Start-Sleep -Milliseconds 20
  }
  if (Test-Held $VK_MENU) { Send-Key $VK_MENU $KEYUP }
  if (Test-Held $VK_SHIFT) { Send-Key $VK_SHIFT $KEYUP }

  Send-Key $VK_CONTROL 0
  Send-Key $VK_C 0
  Send-Key $VK_C $KEYUP
  Send-Key $VK_CONTROL $KEYUP

  $after = $before
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 20
    $after = [DeskSel]::GetClipboardSequenceNumber()
    if ($after -ne $before) { Start-Sleep -Milliseconds 40; break }
  }
  [Console]::Out.WriteLine("done`t$before`t$after`t$title`t")
  [Console]::Out.Flush()
}
