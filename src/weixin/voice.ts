import { spawn } from 'node:child_process'
import { decode, encode, getDuration, isSilk, isWav } from 'silk-wasm'
import { ToolError } from '../tools/tool_calling/errors.js'

// 固定脚本只读标准输入，消息文字和音频都不拼进命令。
const speech = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$data = [Convert]::FromBase64String([Console]::In.ReadToEnd())
$format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000, 16, 1)
`
const synthesize = `
$stream = [IO.MemoryStream]::new()
$s = [System.Speech.Synthesis.SpeechSynthesizer]::new()
$s.SetOutputToAudioStream($stream, $format)
$s.Speak([Text.Encoding]::UTF8.GetString($data))
[Console]::Write([Convert]::ToBase64String($stream.ToArray()))
$s.Dispose()
`
const recognize = `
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

async function localSpeech(script: string, input: Buffer, signal: AbortSignal): Promise<Buffer> {
  if (process.platform !== 'win32') throw new Error('本机无 Windows 语音服务')
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(speech + script, 'utf16le').toString('base64')], {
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

export async function speak(text: string, signal: AbortSignal) {
  try {
    const pcm = await localSpeech(synthesize, Buffer.from(text), signal)
    if (!pcm.length || pcm.length > 60 * 32000) throw new Error()
    return Buffer.from((await encode(pcm, 16000)).data)
  } catch {
    signal.throwIfAborted()
    throw new ToolError('unsupported_file', '本机语音合成失败，请检查 Windows 语音服务或将内容缩短到一分钟内。')
  }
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
  return (await localSpeech(recognize, Buffer.from(pcm.data), signal)).toString('utf8').trim()
}
