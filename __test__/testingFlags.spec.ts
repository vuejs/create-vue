/// <reference types="node" />

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vite-plus/test'

const cli = fileURLToPath(new URL('../bundle.js', import.meta.url))

function scaffold(...flags: string[]) {
  const cwd = mkdtempSync(join(tmpdir(), 'create-vue-testing-flags-'))
  try {
    execFileSync(process.execPath, [cli, 'app', ...flags], { cwd })
    return JSON.parse(readFileSync(join(cwd, 'app', 'package.json'), 'utf8')).devDependencies
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

describe('testing flags', () => {
  it.each(['--tests', '--with-tests'])('scaffolds Vitest and Playwright for %s', (flag) => {
    const dependencies = scaffold(flag)

    expect(dependencies).toHaveProperty('vitest')
    expect(dependencies).toHaveProperty('@playwright/test')
    expect(dependencies).not.toHaveProperty('cypress')
  })

  it('still scaffolds Cypress when requested explicitly', () => {
    const dependencies = scaffold('--cypress')

    expect(dependencies).toHaveProperty('cypress')
    expect(dependencies).not.toHaveProperty('@playwright/test')
  })
})
