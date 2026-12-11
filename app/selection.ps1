# DeskAssistant 선택 글 가져오기 도우미 (Windows)
# 'copy' 한 줄을 받으면: 단축키를 뗄 때까지 잠깐 기다린 뒤 Ctrl+C 를 보내고,
# 'done<TAB>전 번호<TAB>후 번호<TAB>앞 창 제목<TAB>표식<TAB>프로세스 이름' 을 돌려준다.
# 앞 창이 터미널이면 Ctrl+C 가 실행 중인 명령을 끊으므로 보내지 않고 표식에 terminal 을 적는다.
# 'keys<TAB>SendKeys 표기' : 앞 창에 키 입력을 보낸다 (액션 링의 키 입력 보내기·자주 쓰는 문구)
# 'waitup' : Ctrl·Alt·Shift·Win 을 모두 뗄 때까지 기다렸다가 'up' 을 돌려준다 (누르고 있는 동안만 링 보이기)
# 'focus<TAB>창 번호' : 링 창을 앞 창으로 가져온다. 이 앱(Electron)은 Ctrl+C 를 보낸 뒤 OS 가 초점 가져오기를
#   막으므로, 방금 입력을 만든 이 도우미가 대신 가져온다. 'focus-ok' 또는 'focus-fail' 을 돌려준다.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class DeskKeys {
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool AllowSetForegroundWindow(int pid);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  public static bool Bring(IntPtr h) {
    IntPtr fg = GetForegroundWindow();
    if (fg == h) return true;
    uint pid;
    uint fgThread = GetWindowThreadProcessId(fg, out pid);
    uint me = GetCurrentThreadId();
    bool attached = fgThread != 0 && fgThread != me && AttachThreadInput(me, fgThread, true);
    try { BringWindowToTop(h); SetForegroundWindow(h); }
    finally { if (attached) AttachThreadInput(me, fgThread, false); }
    return GetForegroundWindow() == h;
  }
}
"@
$KEYUP = 2
$TERMINALS = @('WindowsTerminal', 'cmd', 'powershell', 'pwsh', 'conhost', 'wezterm-gui', 'alacritty', 'mintty', 'OpenConsole')
function Down($vk) { return ([DeskKeys]::GetAsyncKeyState($vk) -band 0x8000) -ne 0 }
[Console]::Out.WriteLine('ready'); [Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line.StartsWith("keys`t")) {
    $spec = $line.Substring(5)
    $t = 0
    while (((Down 0x12) -or (Down 0x11) -or (Down 0x10) -or (Down 0x5B)) -and $t -lt 1500) { Start-Sleep -Milliseconds 15; $t += 15 }
    try { [System.Windows.Forms.SendKeys]::SendWait($spec); [Console]::Out.WriteLine("keys-ok") } catch { [Console]::Out.WriteLine("keys-fail") }
    [Console]::Out.Flush()
    continue
  }
  if ($line.StartsWith("focus`t")) {
    $ok = $false
    try { $ok = [DeskKeys]::Bring([IntPtr][Int64]$line.Substring(6)) } catch { $ok = $false }
    if ($ok) { [Console]::Out.WriteLine('focus-ok') } else { [Console]::Out.WriteLine('focus-fail') }
    [Console]::Out.Flush()
    continue
  }
  if ($line -eq 'waitup') {
    $t = 0
    while (((Down 0x12) -or (Down 0x11) -or (Down 0x10) -or (Down 0x5B)) -and $t -lt 15000) { Start-Sleep -Milliseconds 20; $t += 20 }
    [Console]::Out.WriteLine('up'); [Console]::Out.Flush()
    continue
  }
  if ($line -ne 'copy') { continue }
  $t = 0
  while (((Down 0x12) -or (Down 0x11) -or (Down 0x10) -or (Down 0x5B)) -and $t -lt 700) { Start-Sleep -Milliseconds 15; $t += 15 }
  $hwnd = [DeskKeys]::GetForegroundWindow()
  $sb = New-Object System.Text.StringBuilder 256
  [void][DeskKeys]::GetWindowText($hwnd, $sb, 256)
  $title = $sb.ToString() -replace "`t", ' '
  $procId = 0
  [void][DeskKeys]::GetWindowThreadProcessId($hwnd, [ref]$procId)
  $pname = ''
  try { $pname = (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch { $pname = '' }
  $before = [DeskKeys]::GetClipboardSequenceNumber()
  if ($TERMINALS -contains $pname) {
    [Console]::Out.WriteLine("done`t$before`t$before`t$title`tterminal`t$pname"); [Console]::Out.Flush()
    continue
  }
  [DeskKeys]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)
  [DeskKeys]::keybd_event(0x43, 0, 0, [UIntPtr]::Zero)
  [DeskKeys]::keybd_event(0x43, 0, $KEYUP, [UIntPtr]::Zero)
  [DeskKeys]::keybd_event(0x11, 0, $KEYUP, [UIntPtr]::Zero)
  # 방금 입력을 만든 이 도우미가 '앞 창 가져오기 허락'을 넘겨 준다 → 링 창의 focus() 가 막히지 않는다
  [void][DeskKeys]::AllowSetForegroundWindow(-1)
  $w = 0
  while ([DeskKeys]::GetClipboardSequenceNumber() -eq $before -and $w -lt 350) { Start-Sleep -Milliseconds 15; $w += 15 }
  Start-Sleep -Milliseconds 40
  $after = [DeskKeys]::GetClipboardSequenceNumber()
  [Console]::Out.WriteLine("done`t$before`t$after`t$title`t`t$pname"); [Console]::Out.Flush()
}
