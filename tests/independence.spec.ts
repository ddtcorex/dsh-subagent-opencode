import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const FOREIGN_DEP = /^@ddtcorex\/dsh-maestro-/

function srcFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...srcFiles(full))
    else out.push(full)
  }
  return out
}

describe('plugin independence', () => {
  it('depends on no dsh-maestro package', () => {
    for (const section of ['dependencies', 'peerDependencies', 'devDependencies']) {
      for (const key of Object.keys(pkg[section] ?? {})) {
        expect(key, `${section}.${key}`).not.toMatch(FOREIGN_DEP)
      }
    }
  })

  it('imports no dsh-maestro package anywhere under src/', () => {
    for (const file of srcFiles(join(root, 'src'))) {
      const text = readFileSync(file, 'utf8')
      for (const m of text.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"](@ddtcorex\/dsh-maestro-[^'"]+)['"]/g)) {
        const name = m[1].split('/').slice(0, 2).join('/')
        expect(name, `${file} imports ${m[1]}`).toBe(pkg.name)
      }
    }
  })
})
