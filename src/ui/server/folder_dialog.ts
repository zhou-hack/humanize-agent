import { execFile } from 'node:child_process'

const DIALOG_TIMEOUT_MS = 10 * 60 * 1000

const WINDOWS_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = '选择工作区文件夹'
$dialog.ShowNewFolderButton = $true
if ($env:HUMANIZE_PICK_START -and (Test-Path -LiteralPath $env:HUMANIZE_PICK_START)) {
  $dialog.SelectedPath = $env:HUMANIZE_PICK_START
}
if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
  [Console]::Out.Write($dialog.SelectedPath)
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
    const args = ['-NoProfile', '-NonInteractive', '-STA', '-Command', WINDOWS_SCRIPT]
    return ['powershell.exe', 'pwsh.exe'].map(file => ({
      file,
      args,
      env: { HUMANIZE_PICK_START: startPath }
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
          // 找不到可执行文件时换下一个候选；非零退出（含用户取消）视为未选择。
          resolve(code === 'ENOENT' ? 'missing' : null)
          return
        }
        const picked = stdout.replace(/[\r\n]+$/, '')
        resolve(picked || null)
      }
    )
  })
}
