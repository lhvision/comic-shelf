import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const srcDir = path.resolve(rootDir, 'extension')
const distDir = path.resolve(rootDir, 'dist')
const zipFile = path.resolve(distDir, 'paper-room-extension.zip')
const tmpZipFile = `${zipFile}.tmp`

const EXCLUDED_SUFFIXES = ['.md', '.d.ts', '.map']

/**
 * 打包前校验 manifest.json 与整个 extension/ 目录树（覆盖 Python 与 zip 两条归档路径，严禁符号链接与越界文件）
 */
function validateExtensionManifest() {
  const manifestPath = path.join(srcDir, 'manifest.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'))
  if (manifest.manifest_version !== 3) {
    throw new Error(`Expected manifest_version 3, got ${manifest.manifest_version}`)
  }

  const realSrcRoot = fs.realpathSync(srcDir)
  const requiredPaths = [
    manifest.background?.service_worker,
    manifest.options_ui?.page,
    ...Object.values(manifest.icons ?? {}),
    ...Object.values(manifest.action?.default_icon ?? {}),
  ].filter((p) => typeof p === 'string' && p.length > 0)

  for (const rel of requiredPaths) {
    const abs = path.resolve(srcDir, rel)
    const stat = fs.lstatSync(abs)
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`Manifest asset must be a regular non-symlink file: ${rel}`)
    }
    const real = fs.realpathSync(abs)
    if (!real.startsWith(realSrcRoot + path.sep)) {
      throw new Error(`Manifest asset escapes extension directory: ${rel}`)
    }
  }

  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const fullPath = path.join(dir, entry.name)
      const stat = fs.lstatSync(fullPath)
      if (stat.isSymbolicLink()) {
        throw new Error(`Refusing to package symlink inside extension directory: ${fullPath}`)
      }
      if (stat.isDirectory()) {
        walk(fullPath)
        continue
      }
      if (EXCLUDED_SUFFIXES.some((suffix) => entry.name.endsWith(suffix))) continue
      const real = fs.realpathSync(fullPath)
      if (!real.startsWith(realSrcRoot + path.sep)) {
        throw new Error(`Refusing to package file outside extension directory: ${fullPath}`)
      }
    }
  }
  walk(srcDir)
}

validateExtensionManifest()

if (!fs.existsSync(distDir)) {
  fs.mkdirSync(distDir, { recursive: true })
}

// 直接将 extension/ 归档打包为确定性发布 Zip，严格拒绝符号链接与非运行时资产，并原子落盘
const pythonScript = `
import os, sys, zipfile

src_dir, tmp_zip, zip_path = sys.argv[1], sys.argv[2], sys.argv[3]
EXCLUDE_SUFFIXES = ('.md', '.d.ts', '.map')
real_root = os.path.realpath(src_dir)

try:
    with zipfile.ZipFile(tmp_zip, 'w', zipfile.ZIP_DEFLATED) as zf:
        for root, dirs, files in os.walk(src_dir, followlinks=False):
            dirs[:] = sorted(
                d for d in dirs
                if not d.startswith('.') and not os.path.islink(os.path.join(root, d))
            )
            for f in sorted(files):
                if f.startswith('.') or f.endswith(EXCLUDE_SUFFIXES):
                    continue
                full_path = os.path.join(root, f)
                if os.path.islink(full_path):
                    raise RuntimeError(f'Refusing to package symlink: {full_path}')
                real_file = os.path.realpath(full_path)
                if not real_file.startswith(real_root + os.sep):
                    raise RuntimeError(f'Refusing to package file outside extension dir: {full_path}')
                arcname = os.path.relpath(full_path, src_dir).replace(os.sep, '/')
                info = zipfile.ZipInfo(arcname, date_time=(1980, 1, 1, 0, 0, 0))
                info.compress_type = zipfile.ZIP_DEFLATED
                info.external_attr = 0o644 << 16
                with open(full_path, 'rb') as fp:
                    zf.writestr(info, fp.read())
    os.replace(tmp_zip, zip_path)
except Exception:
    if os.path.exists(tmp_zip):
        os.remove(tmp_zip)
    raise
print(f'✅ Successfully packaged {zip_path} ({os.path.getsize(zip_path)} bytes)')
`

try {
  execFileSync('python3', ['-c', pythonScript, srcDir, tmpZipFile, zipFile], { stdio: 'inherit' })
} catch (err) {
  if (err?.code !== 'ENOENT') {
    throw err
  }
  fs.rmSync(tmpZipFile, { force: true })
  try {
    execFileSync(
      'zip',
      ['-r', '-D', tmpZipFile, '.', '-x', '*.md', '*.d.ts', '*.map', '.*', '*/.*'],
      {
        cwd: srcDir,
        stdio: 'inherit',
      },
    )
    fs.renameSync(tmpZipFile, zipFile)
    console.log(`✅ Successfully packaged ${zipFile} (${fs.statSync(zipFile).size} bytes)`)
  } catch (zipErr) {
    fs.rmSync(tmpZipFile, { force: true })
    throw zipErr
  }
}
