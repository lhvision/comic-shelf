import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const srcDir = path.resolve(rootDir, 'extension')
const distDir = path.resolve(rootDir, 'dist')
const zipFile = path.resolve(distDir, 'paper-room-extension.zip')

if (!fs.existsSync(distDir)) {
  fs.mkdirSync(distDir, { recursive: true })
}

// 直接将 extension/ 归档打包为发布 Zip，严格排除文档、类型声明、SourceMap 与隐藏文件/目录等非运行时资产
const pythonScript = `
import os, sys, zipfile

src_dir, zip_path = sys.argv[1], sys.argv[2]
EXCLUDE_SUFFIXES = ('.md', '.d.ts', '.map')

with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED) as zf:
    for root, dirs, files in os.walk(src_dir):
        dirs[:] = sorted(d for d in dirs if not d.startswith('.'))
        for f in sorted(files):
            if f.startswith('.') or f.endswith(EXCLUDE_SUFFIXES):
                continue
            full_path = os.path.join(root, f)
            arcname = os.path.relpath(full_path, src_dir).replace(os.sep, '/')
            zf.write(full_path, arcname)
print(f'✅ Successfully packaged {zip_path} ({os.path.getsize(zip_path)} bytes)')
`

try {
  execFileSync('python3', ['-c', pythonScript, srcDir, zipFile], { stdio: 'inherit' })
} catch {
  fs.rmSync(zipFile, { force: true })
  execFileSync(
    'zip',
    ['-r', '-y', '-D', zipFile, '.', '-x', '*.md', '*.d.ts', '*.map', '.*', '*/.*'],
    {
      cwd: srcDir,
      stdio: 'inherit',
    },
  )
  console.log(`✅ Successfully packaged ${zipFile} (${fs.statSync(zipFile).size} bytes)`)
}
