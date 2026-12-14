import { spawn } from 'node:child_process'
import { decode, encode, getDuration, isSilk, isWav } from 'silk-wasm'
import { ToolError } from '../tools/tool_calling/errors.js'

// 固定识别脚本从标准输入读取音频。
const recognize = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$data = [Convert]::FromBase64String([Console]::In.ReadToEnd())
$format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000, 16, 1)
$r = [System.Speech.Recognition.SpeechRecognitionEngine]::new()
$r.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
$r.SetInputToAudioStream([IO.MemoryStream]::new($data), $format)
try {
  while ($null -ne ($result = $r.Recognize())) { $text += $result.Text }
} catch [InvalidOperationException] {
  if (!$text) { throw }
}
[Console]::Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$text)))
$r.Dispose()
`

async function localSpeech(input: Buffer, signal: AbortSignal): Promise<Buffer> {
  if (process.platform !== 'win32') throw new Error('本机无 Windows 语音服务')
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(recognize, 'utf16le').toString('base64')], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
      signal: AbortSignal.any([signal, AbortSignal.timeout(25000)])
    })
    let output = ''
    child.on('error', reject)
    child.stdin.on('error', reject)
    child.stdout.on('data', chunk => {
      output += chunk
      if (output.length > 5 * 1024 * 1024) child.kill()
    })
    child.on('close', code => code === 0 ? resolve(Buffer.from(output, 'base64')) : reject(new Error('语音服务失败')))
    child.stdin.end(input.toString('base64'))
  })
}

export async function voiceData(bytes: Buffer) {
  if (isWav(bytes)) bytes = Buffer.from((await encode(bytes, 0)).data)
  if (!isSilk(bytes)) throw new ToolError('unsupported_file', '语音仅支持 SILK 或 WAV。')
  const duration = getDuration(bytes)
  if (!duration || duration > 60000) throw new ToolError('limit_exceeded', '语音长度需在一分钟内。')
  return { bytes, duration }
}

export async function transcribe(bytes: Buffer, signal: AbortSignal) {
  if (process.platform !== 'win32' || bytes.length > 1024 * 1024 || !isSilk(bytes) || getDuration(bytes) > 65000) return ''
  const pcm = await decode(bytes, 16000)
  return (await localSpeech(Buffer.from(pcm.data), signal)).toString('utf8').trim()
}
