// Child processes receive only the runtime paths and locale they need.
// In particular, never forward model keys, proxies, shell startup hooks or tokens.
export function toolEnvironment(source = process.env) {
  const env = { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }
  for (const name of ['PATH', 'PATHEXT', 'SystemRoot', 'WINDIR', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ']) {
    if (source[name] !== undefined) env[name] = source[name]
  }
  return env
}
