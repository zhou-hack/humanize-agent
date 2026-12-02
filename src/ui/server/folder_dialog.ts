import { execFile } from 'node:child_process'

const DIALOG_TIMEOUT_MS = 10 * 60 * 1000

// 新式（Vista 风格）文件夹选择框：带地址栏、侧边栏和文件列表，即 IFileOpenDialog 的 FOS_PICKFOLDERS 模式。
const WINDOWS_CSHARP = `
using System;
using System.Runtime.InteropServices;

public static class HumanizeFolderPicker {
  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
  class FileOpenDialog {}

  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileDialog {
    [PreserveSig] int Show(IntPtr parent);
    void SetFileTypes(uint count, IntPtr specs);
    void SetFileTypeIndex(uint index);
    void GetFileTypeIndex(out uint index);
    void Advise(IntPtr events, out uint cookie);
    void Unadvise(uint cookie);
    void SetOptions(uint options);
    void GetOptions(out uint options);
    void SetDefaultFolder(IShellItem item);
    void SetFolder(IShellItem item);
    void GetFolder(out IShellItem item);
    void GetCurrentSelection(out IShellItem item);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
    void GetResult(out IShellItem item);
    void AddPlace(IShellItem item, int placement);
    void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string extension);
    void Close(int hr);
    void SetClientGuid(ref Guid guid);
    void ClearClientData();
    void SetFilter(IntPtr filter);
  }

  [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem {
    void BindToHandler(IntPtr bc, ref Guid handler, ref Guid riid, out IntPtr result);
    void GetParent(out IShellItem parent);
    void GetDisplayName(uint form, [MarshalAs(UnmanagedType.LPWStr)] out string name);
    void GetAttributes(uint mask, out uint attributes);
    void Compare(IShellItem other, uint hint, out int order);
  }

  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr bc, ref Guid riid, out IShellItem item);

  public static string Pick(IntPtr owner, string start) {
    IFileDialog dialog = (IFileDialog)new FileOpenDialog();
    uint options;
    dialog.GetOptions(out options);
    // FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST
    dialog.SetOptions(options | 0x20 | 0x40 | 0x800);
    dialog.SetTitle("选择工作区文件夹");
    if (!string.IsNullOrEmpty(start)) {
      try {
        Guid iid = new Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe");
        IShellItem folder;
        SHCreateItemFromParsingName(start, IntPtr.Zero, ref iid, out folder);
        dialog.SetFolder(folder);
      } catch (Exception) {}
    }
    int hr = dialog.Show(owner);
    if (hr == unchecked((int)0x800704C7)) return null; // ERROR_CANCELLED
    if (hr != 0) Marshal.ThrowExceptionForHR(hr);
    IShellItem result;
    dialog.GetResult(out result);
    string path;
    result.GetDisplayName(0x80058000, out path); // SIGDN_FILESYSPATH
    return path;
  }
}
`

// 用一个隐藏的置顶窗口作为对话框的 owner，避免对话框被浏览器窗口盖住。
const WINDOWS_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
${WINDOWS_CSHARP}
'@
$owner = New-Object System.Windows.Forms.Form -Property @{
  TopMost = $true; ShowInTaskbar = $false; FormBorderStyle = 'None'
  StartPosition = 'CenterScreen'; Opacity = 0; Width = 1; Height = 1
}
$owner.Show()
try {
  $picked = [HumanizeFolderPicker]::Pick($owner.Handle, $env:HUMANIZE_PICK_START)
  if ($picked) { [Console]::Out.Write($picked) }
} finally {
  $owner.Dispose()
}
`

const MAC_SCRIPT = `
on run argv
  set startPath to item 1 of argv
  try
    if startPath is "" then
      set picked to choose folder with prompt "选择工作区文件夹"
    else
      set picked to choose folder with prompt "选择工作区文件夹" default location (POSIX file startPath)
    end if
    return POSIX path of picked
  on error number -128
    return ""
  end try
end run
`

interface DialogCommand {
  file: string
  args: string[]
  env?: Record<string, string>
  failOnExitCode?: boolean
}

export class FolderDialogUnavailableError extends Error {}

/** 返回所选目录；用户取消时返回 null；当前系统没有可用对话框时抛 FolderDialogUnavailableError。 */
export async function pickFolder(startPath: string): Promise<string | null> {
  const commands = dialogCommands(startPath)
  for (const command of commands) {
    const result = await run(command)
    if (result !== 'missing') return result
  }
  throw new FolderDialogUnavailableError('当前系统无法打开文件夹选择对话框')
}

function dialogCommands(startPath: string): DialogCommand[] {
  if (process.platform === 'win32') {
    const encoded = Buffer.from(WINDOWS_SCRIPT, 'utf16le').toString('base64')
    const args = ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded]
    return ['powershell.exe', 'pwsh.exe'].map(file => ({
      file,
      args,
      env: { HUMANIZE_PICK_START: startPath },
      // 脚本内取消是正常退出（无输出），非零退出说明对话框本身出错
      failOnExitCode: true
    }))
  }
  if (process.platform === 'darwin') {
    return [{ file: 'osascript', args: ['-e', MAC_SCRIPT, startPath] }]
  }
  return [
    { file: 'zenity', args: ['--file-selection', '--directory', '--title=选择工作区文件夹', `--filename=${startPath}/`] },
    { file: 'kdialog', args: ['--getexistingdirectory', startPath] }
  ]
}

function run(command: DialogCommand): Promise<string | null | 'missing'> {
  return new Promise(resolve => {
    execFile(
      command.file,
      command.args,
      {
        env: { ...process.env, ...command.env },
        encoding: 'utf8',
        timeout: DIALOG_TIMEOUT_MS,
        windowsHide: false
      },
      (error, stdout) => {
        if (error) {
          const code = (error as NodeJS.ErrnoException).code
          // 找不到可执行文件（或脚本本身失败）时换下一个候选；其余非零退出（含用户取消）视为未选择。
          resolve(code === 'ENOENT' || command.failOnExitCode ? 'missing' : null)
          return
        }
        const picked = stdout.replace(/[\r\n]+$/, '')
        resolve(picked || null)
      }
    )
  })
}
