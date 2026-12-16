import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const localesDir = join(root, 'layers/base/i18n/locales')

type Messages = { [key: string]: string | Messages }

const locales = Object.fromEntries(
  readdirSync(localesDir)
    .filter((file) => file.endsWith('.json'))
    .map((file) => [
      file.replace('.json', ''),
      JSON.parse(readFileSync(join(localesDir, file), 'utf8')) as Messages,
    ]),
)

function keys(messages: Messages, prefix = ''): string[] {
  return Object.entries(messages).flatMap(([key, value]) =>
    typeof value === 'string' ? [prefix + key] : keys(value, `${prefix}${key}.`),
  )
}

function unsorted(messages: Messages, prefix = ''): string[] {
  const own = Object.keys(messages)
  const sorted = [...own].sort((a, b) => a.localeCompare(b, 'en'))
  return [
    ...(own.join() === sorted.join() ? [] : [prefix || '(root)']),
    ...Object.entries(messages).flatMap(([key, value]) =>
      typeof value === 'string' ? [] : unsorted(value, `${prefix}${key}.`),
    ),
  ]
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.(vue|ts)$/.test(entry.name) ? [path] : []
  })
}

// keys written literally in t('…') or $t('…'), dynamic ones like notify messages can't be checked
const usedKeys = [join(root, 'layers/base/app'), join(root, 'app')]
  .flatMap(sourceFiles)
  .flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/(?:\$t|\bt)\(\s*'([^']+)'/g)].map(([, key]) => ({
      key: key!,
      file: file.replace(root, ''),
    })),
  )

describe('translations', () => {
  const english = new Set(keys(locales.en!))

  it.each(Object.keys(locales).filter((code) => code !== 'en'))(
    '%s has the same keys as en',
    (code) => {
      const own = new Set(keys(locales[code]!))
      expect(
        [...english].filter((key) => !own.has(key)),
        'missing',
      ).toEqual([])
      expect(
        [...own].filter((key) => !english.has(key)),
        'extra',
      ).toEqual([])
    },
  )

  it.each(Object.keys(locales))('%s keys are sorted', (code) => {
    expect(unsorted(locales[code]!)).toEqual([])
  })

  it('has every key the code uses', () => {
    expect(usedKeys.length).toBeGreaterThan(50)
    expect(usedKeys.filter(({ key }) => !english.has(key))).toEqual([])
  })
})
