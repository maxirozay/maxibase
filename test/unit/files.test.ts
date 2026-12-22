import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtemp, mkdir, writeFile, utimes, readdir, readFile, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { resetTestState, session, setConfig } from '../setup'
import {
  readUploadBody,
  getSecurePath,
  removeRoot,
  parseRangeHeader,
  getFileURL,
  uploadChunk,
  uploadFile,
  cleanTempUploads,
  copyFile,
  copyFiles,
  listFolder,
  deletePath,
  deleteUserFiles,
  cleanFilename,
  getCacheControl,
  getFile,
  parseMaxAge,
} from '#server-utils/files'
import { parseParts } from '#server-api/files/chunk.post'

beforeEach(resetTestState)

describe('getSecurePath', () => {
  it('prefixes the configured root', () => {
    expect(getSecurePath('u/123/avatar.png')).toBe('files/private/u/123/avatar.png')
    expect(getSecurePath('logo.png', false)).toBe('files/public/logo.png')
  })

  it('does not prefix the root twice', () => {
    expect(getSecurePath('files/private/u/123')).toBe('files/private/u/123')
  })

  it('strips leading slashes and a trailing slash', () => {
    expect(getSecurePath('///u/123/')).toBe('files/private/u/123')
  })

  it('rejects traversal segments', () => {
    for (const path of [
      '../etc/passwd',
      'u/123/../../etc',
      'u/./123',
      '/../secrets',
      'u/123/..hidden',
      'u/123/a..b.png',
    ]) {
      expect(() => getSecurePath(path)).toThrowError(/Invalid path/)
    }
  })

  it('keeps single dots that are part of a name', () => {
    expect(getSecurePath('u/123/.hidden')).toBe('files/private/u/123/.hidden')
    expect(getSecurePath('u/123/file.tar.gz')).toBe('files/private/u/123/file.tar.gz')
  })

  it('follows a relocated root', () => {
    setConfig({ filesPrivateFolder: 'data/secret' })
    expect(getSecurePath('u/1')).toBe('data/secret/u/1')
  })
})

describe('removeRoot', () => {
  it('strips the root prefix once', () => {
    expect(removeRoot('files/private/u/1')).toBe('u/1')
    expect(removeRoot('u/1')).toBe('u/1')
  })
})

describe('getFileURL', () => {
  it('routes private files through the API and public files through the files host', () => {
    expect(getFileURL('files/private/u/1/a.png')).toBe(
      'https://app.test/api/files/u/1/a.png?isPrivate=true',
    )
    expect(getFileURL('files/public/logo.png', false)).toBe('/files/logo.png')
  })

  it('encodes characters that would break the URL', () => {
    expect(getFileURL('files/private/u/1/100% #1?.pdf')).toBe(
      'https://app.test/api/files/u/1/100%25%20%231%3F.pdf?isPrivate=true',
    )
    expect(getFileURL('files/public/été.png', false)).toBe('/files/%C3%A9t%C3%A9.png')
  })
})

describe('parseRangeHeader', () => {
  const size = 1000

  it('returns null without a range', () => {
    expect(parseRangeHeader(undefined, size)).toBeNull()
    expect(parseRangeHeader('items=0-10', size)).toBeNull()
  })

  it('parses a closed range and clamps the end to the last byte', () => {
    expect(parseRangeHeader('bytes=0-99', size)).toEqual({ start: 0, end: 99 })
    expect(parseRangeHeader('bytes=500-5000', size)).toEqual({ start: 500, end: 999 })
  })

  it('treats an open end as the rest of the file', () => {
    expect(parseRangeHeader('bytes=500-', size)).toEqual({ start: 500, end: 999 })
  })

  it('reads a suffix range from the end', () => {
    expect(parseRangeHeader('bytes=-200', size)).toEqual({ start: 800, end: 999 })
    // Asking for more than the file holds yields the whole file, not a negative start.
    expect(parseRangeHeader('bytes=-5000', size)).toEqual({ start: 0, end: 999 })
  })

  it('reports unsatisfiable ranges', () => {
    expect(parseRangeHeader('bytes=1000-', size)).toBe('unsatisfiable')
    expect(parseRangeHeader('bytes=900-100', size)).toBe('unsatisfiable')
    expect(parseRangeHeader('bytes=-0', size)).toBe('unsatisfiable')
  })
})

describe('cleanFilename', () => {
  it('turns spaces and symbols into single dashes and keeps accents', () => {
    expect(cleanFilename('Rapport été 2026 (final).pdf')).toBe('Rapport-été-2026-final.pdf')
    expect(cleanFilename('100% #1?.pdf')).toBe('100-1.pdf')
    expect(cleanFilename('a - b_c.tar.gz')).toBe('a-b_c.tar.gz')
  })

  it('composes decomposed accents so macOS names match', () => {
    expect(cleanFilename('été.png')).toBe('été.png')
  })

  it('drops any folder and trims dashes and dots at the ends', () => {
    expect(cleanFilename('dir/sub/ -name- .txt')).toBe('name.txt')
    expect(cleanFilename('name.')).toBe('name')
  })

  it('keeps a visible name when nothing or only an extension is left', () => {
    expect(cleanFilename('???.pdf')).toBe('file.pdf')
    expect(cleanFilename('.env')).toBe('file.env')
    expect(cleanFilename('***')).toBe('file')
  })
})

describe('getCacheControl', () => {
  it('caches public files for a year and private ones for an hour by default', () => {
    expect(getCacheControl(false)).toBe('public, max-age=31536000')
    expect(getCacheControl(true)).toBe('private, max-age=3600')
  })

  it('uses the given max age', () => {
    expect(getCacheControl(false, 60)).toBe('public, max-age=60')
    expect(getCacheControl(true, 60)).toBe('private, max-age=60')
  })

  it('disables caching for a max age of 0', () => {
    expect(getCacheControl(false, 0)).toBe('no-store, no-cache')
    expect(getCacheControl(true, 0)).toBe('no-store, no-cache')
  })
})

describe('parseMaxAge', () => {
  it('reads whole seconds and leaves a missing value undefined', () => {
    expect(parseMaxAge('60')).toBe(60)
    expect(parseMaxAge('0')).toBe(0)
    expect(parseMaxAge('')).toBeUndefined()
    expect(parseMaxAge(undefined)).toBeUndefined()
  })

  it('rejects anything but a non-negative integer with a 400', () => {
    for (const value of ['-1', '1.5', 'abc', 'Infinity']) {
      expect(() => parseMaxAge(value)).toThrow(expect.objectContaining({ statusCode: 400 }))
    }
  })
})

describe('upload size limit', () => {
  const event = {} as any
  const chunkUpload = (chunk: Buffer, totalChunks: number) =>
    uploadChunk(event, {
      chunkIndex: 0,
      totalChunks,
      filename: 'big.bin',
      type: 'application/octet-stream',
      chunk,
      path: 'u/123',
      isPrivate: true,
      parts: [],
    })

  it('rejects more chunks than the max size allows', async () => {
    await expect(chunkUpload(Buffer.alloc(1), 3)).rejects.toMatchObject({ statusCode: 413 })
  })

  it('rejects a filename containing ..', async () => {
    session.user = { id: '123' }
    for (const filename of ['..', 'a..b.png']) {
      await expect(
        uploadChunk(event, {
          chunkIndex: 0,
          totalChunks: 1,
          filename,
          type: 'application/octet-stream',
          chunk: Buffer.alloc(1),
          path: 'u/123',
          isPrivate: true,
          parts: [],
        }),
      ).rejects.toMatchObject({ statusCode: 400, message: 'Invalid path' })
    }
  })
})

describe('parseParts', () => {
  it('accepts S3 parts, local parts and nothing', () => {
    expect(parseParts('[{"ETag":"e1","PartNumber":1},{"PartNumber":2}]')).toEqual([
      { ETag: 'e1', PartNumber: 1 },
      { PartNumber: 2 },
    ])
    expect(parseParts(undefined)).toEqual([])
    expect(parseParts('')).toEqual([])
  })

  it('rejects malformed parts with a 400', () => {
    for (const value of ['{', '{}', '[{"PartNumber":0}]', '[{"PartNumber":"1"}]', '[null]']) {
      expect(() => parseParts(value)).toThrowError(
        expect.objectContaining({ statusCode: 400, message: 'Invalid chunk upload' }),
      )
    }
  })
})

describe('readUploadBody', () => {
  const MB = 1024 * 1024
  const readFormData = vi.fn(async () => new FormData())
  const event = { req: { formData: readFormData } } as any
  const getRequestHeader = vi.mocked((globalThis as any).getRequestHeader)

  beforeEach(() => {
    session.user = { id: '123' }
    getRequestHeader.mockReset()
    readFormData.mockClear()
  })

  it('rejects an anonymous request before reading the body', async () => {
    delete session.user
    await expect(readUploadBody(event, 5)).rejects.toMatchObject({ statusCode: 401 })
    expect(readFormData).not.toHaveBeenCalled()
  })

  it('rejects a body without a length', async () => {
    await expect(readUploadBody(event, 5)).rejects.toMatchObject({ statusCode: 411 })
    expect(readFormData).not.toHaveBeenCalled()
  })

  it('rejects a body over the limit before reading it', async () => {
    getRequestHeader.mockReturnValue(String(6 * MB + 1))
    await expect(readUploadBody(event, 5)).rejects.toMatchObject({ statusCode: 413 })
    expect(readFormData).not.toHaveBeenCalled()
  })

  it('reads a body within the limit', async () => {
    getRequestHeader.mockReturnValue(String(5 * MB))
    await readUploadBody(event, 5)
    expect(readFormData).toHaveBeenCalledOnce()
  })

  it('returns nothing for a body that is not form data', async () => {
    getRequestHeader.mockReturnValue('10')
    readFormData.mockRejectedValueOnce(new TypeError('Could not parse content as FormData.'))
    expect(await readUploadBody(event, 5)).toBeUndefined()
  })
})

describe('cleanTempUploads', () => {
  let cwd: string

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'nuxt-base-'))
    vi.spyOn(process, 'cwd').mockReturnValue(cwd)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(cwd, { recursive: true, force: true })
  })

  it('deletes uploads without a chunk for 24 hours and keeps recent ones', async () => {
    const tempDir = join(cwd, 'files', 'temp')
    const stale = join(tempDir, 'stale')
    await mkdir(stale, { recursive: true })
    await writeFile(join(stale, '0'), 'a')
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000)
    await utimes(join(stale, '0'), old, old)
    await utimes(stale, old, old)

    await mkdir(join(tempDir, 'recent'))
    await writeFile(join(tempDir, 'recent', '0'), 'a')

    await cleanTempUploads()

    expect(await readdir(tempDir)).toEqual(['recent'])
  })

  it('does nothing before any chunked upload', async () => {
    await expect(cleanTempUploads()).resolves.toBeUndefined()
  })
})

describe('copyFile and deletePath', () => {
  const event = {} as any
  let cwd: string
  const privatePath = (path: string) => join(cwd, 'files', 'private', path)

  beforeEach(async () => {
    session.user = { id: '123' }
    cwd = await mkdtemp(join(tmpdir(), 'nuxt-base-'))
    vi.spyOn(process, 'cwd').mockReturnValue(cwd)
    await mkdir(privatePath('u/123'), { recursive: true })
    await writeFile(privatePath('u/123/a.txt'), 'hello')
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(cwd, { recursive: true, force: true })
  })

  it('leaves a file copied or moved onto itself untouched', async () => {
    await copyFile(event, 'u/123/a.txt', 'u/123/a.txt')
    await copyFile(event, 'u/123/a.txt', 'u/123//a.txt/', { deleteSrc: true })
    expect(await readFile(privatePath('u/123/a.txt'), 'utf8')).toBe('hello')
  })

  it('moves a file', async () => {
    await copyFile(event, 'u/123/a.txt', 'u/123/sub/b.txt', { deleteSrc: true })
    expect(await readFile(privatePath('u/123/sub/b.txt'), 'utf8')).toBe('hello')
    expect(await readdir(privatePath('u/123'))).toEqual(['sub'])
  })

  it('copies a folder whose name has a dot', async () => {
    await mkdir(privatePath('u/123/v1.2'))
    await writeFile(privatePath('u/123/v1.2/b.txt'), 'nested')
    await copyFiles(event, 'u/123/v1.2', 'u/123/v1.3')
    expect(await readFile(privatePath('u/123/v1.3/b.txt'), 'utf8')).toBe('nested')
  })

  it('copies a single file through copyFiles', async () => {
    await copyFiles(event, 'u/123/a.txt', 'u/123/b.txt')
    expect(await readFile(privatePath('u/123/b.txt'), 'utf8')).toBe('hello')
  })

  it('refuses to copy a folder into itself, but moves it in', async () => {
    await mkdir(privatePath('u/123/dir'))
    await writeFile(privatePath('u/123/dir/b.txt'), 'nested')
    await expect(copyFiles(event, 'u/123/dir', 'u/123/dir/sub')).rejects.toMatchObject({
      statusCode: 400,
    })
    await expect(copyFiles(event, 'u/123', 'u/123/dir', { deleteSrc: true })).rejects.toMatchObject(
      {
        statusCode: 400,
      },
    )
    expect(await readdir(privatePath('u/123/dir'))).toEqual(['b.txt'])
  })

  it('refuses a copy over the file or size limit, but not a move', async () => {
    await mkdir(privatePath('u/123/f'))
    await writeFile(privatePath('u/123/f/x.txt'), 'x')
    await writeFile(privatePath('u/123/f/y.txt'), 'y')
    setConfig({ filesCopy: { maxFiles: 1, maxSize: 1 } })
    await expect(copyFiles(event, 'u/123/f', 'u/123/g')).rejects.toMatchObject({ statusCode: 413 })

    setConfig({ filesCopy: { maxFiles: 10, maxSize: 0.000001 } })
    await expect(copyFiles(event, 'u/123/a.txt', 'u/123/b.txt')).rejects.toMatchObject({
      statusCode: 413,
    })
    await copyFiles(event, 'u/123/a.txt', 'u/123/b.txt', { deleteSrc: true })
    expect(await readFile(privatePath('u/123/b.txt'), 'utf8')).toBe('hello')
  })

  it('rejects copying a source that does not exist', async () => {
    await expect(copyFiles(event, 'u/123/missing', 'u/123/b')).rejects.toMatchObject({
      statusCode: 404,
    })
  })

  it('lists a path naming a file as that file alone', async () => {
    const files = await listFolder(event, 'u/123/a.txt')
    expect(files.map((file) => file.path)).toEqual(['u/123/a.txt'])
  })

  it('refuses to delete the root folder', async () => {
    session.user = { id: '1', role: 'admin' }
    for (const path of ['/', '//', '///']) {
      await expect(deletePath(event, path)).rejects.toMatchObject({
        statusCode: 400,
        message: 'Invalid path',
      })
    }
    expect(await readFile(privatePath('u/123/a.txt'), 'utf8')).toBe('hello')
  })

  it('deletes a file and its emptied folders', async () => {
    await deletePath(event, 'u/123/a.txt')
    expect(await readdir(join(cwd, 'files', 'private'))).toEqual([])
  })

  // Run by the clean task, without a session
  it('deletes a user folder, private and public, and nobody else', async () => {
    delete session.user
    const publicPath = (path: string) => join(cwd, 'files', 'public', path)
    await mkdir(publicPath('u/123'), { recursive: true })
    await writeFile(publicPath('u/123/b.txt'), 'public')
    await mkdir(privatePath('u/1234'))
    await writeFile(privatePath('u/1234/c.txt'), 'other')
    await deleteUserFiles('123')
    expect(await readdir(privatePath('u'))).toEqual(['1234'])
    expect(await readdir(join(cwd, 'files', 'public'))).toEqual([])
  })

  // Most users never upload: no u/{id} folder, and here no public folder at all
  it('deletes nothing for a user without files', async () => {
    delete session.user
    await deleteUserFiles('456')
    expect(await readFile(privatePath('u/123/a.txt'), 'utf8')).toBe('hello')
  })

  it('stores an upload at a path that looks like a file', async () => {
    const file = new File(['img'], 'photo.jpg')
    await uploadFile(event, file, { path: 'u/123/avatar.png' })
    expect(await readFile(privatePath('u/123/avatar.png'), 'utf8')).toBe('img')
  })

  it('stores an upload inside a folder with a dot when the path ends with a slash', async () => {
    const file = new File(['nested'], 'b.txt')
    await uploadFile(event, file, { path: 'u/123/v1.2/' })
    expect(await readFile(privatePath('u/123/v1.2/b.txt'), 'utf8')).toBe('nested')
  })

  it('stores an upload under its cleaned name', async () => {
    const url = await uploadChunk(event, {
      chunkIndex: 0,
      totalChunks: 1,
      filename: 'Rapport été (final).pdf',
      type: 'application/pdf',
      chunk: Buffer.from('pdf'),
      path: 'u/123',
      isPrivate: true,
      parts: [],
    })
    expect(url).toBe(
      'https://app.test/api/files/u/123/Rapport-%C3%A9t%C3%A9-final.pdf?isPrivate=true',
    )
    expect(await readFile(privatePath('u/123/Rapport-été-final.pdf'), 'utf8')).toBe('pdf')
  })

  it('rejects a missing source without creating the destination', async () => {
    await expect(copyFile(event, 'u/123/missing.txt', 'u/123/sub/b.txt')).rejects.toMatchObject({
      statusCode: 404,
    })
    expect(await readdir(privatePath('u/123'))).toEqual(['a.txt'])
  })
})

describe('getFile', () => {
  let event: any
  let cwd: string

  beforeEach(async () => {
    session.user = { id: '123' }
    cwd = await mkdtemp(join(tmpdir(), 'nuxt-base-'))
    vi.spyOn(process, 'cwd').mockReturnValue(cwd)
    await mkdir(join(cwd, 'files', 'private', 'u/123'), { recursive: true })
    for (const name of ['report.pdf', 'notes']) {
      await writeFile(join(cwd, 'files', 'private', 'u/123', name), 'hello')
    }
    event = { res: { headers: new Headers() } }
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(cwd, { recursive: true, force: true })
  })

  const contentType = async (path: string) => {
    const stream: any = await getFile(event, path, { isPrivate: true })
    await stream.cancel()
    return event.res.headers.get('Content-Type')
  }

  it('serves a local file with the type of its extension', async () => {
    expect(await contentType('u/123/report.pdf')).toBe('application/pdf')
  })

  it('falls back to a download type without a known extension', async () => {
    expect(await contentType('u/123/notes')).toBe('application/octet-stream')
  })

  // Every file function defaults to private, so a forgotten flag never reaches the other tree
  it('reads from the private files by default', async () => {
    const stream: any = await getFile(event, 'u/123/report.pdf')
    await stream.cancel()
    await expect(getFile(event, 'u/123/report.pdf', { isPrivate: false })).rejects.toMatchObject({
      statusCode: 404,
    })
  })
})

describe('organization folders', () => {
  const event = {} as any

  beforeEach(() => {
    session.user = { id: 'admin-1', role: 'admin' }
    vi.stubGlobal('requireOrganizationMember', async (_event: unknown, orgId: string) => {
      if (orgId === 'member-org') return { role: 'member' }
      throw Object.assign(new Error('Insufficient permissions'), { statusCode: 403 })
    })
  })

  afterEach(() => vi.unstubAllGlobals())

  it.each(['o/org-1', '/o/org-1', '//o/org-1/a.txt', 'files/private/o/org-1', 'o'])(
    'keeps a global admin out of %s without a membership',
    async (path) => {
      await expect(listFolder(event, path)).rejects.toMatchObject({ statusCode: 403 })
    },
  )

  it('lets any member into the organization folder', async () => {
    session.user = { id: 'user-1' }
    await expect(listFolder(event, 'o/member-org/docs')).resolves.toEqual([])
    await expect(listFolder(event, 'o/other-org')).rejects.toMatchObject({ statusCode: 403 })
  })

  it('still lets a global admin into user folders', async () => {
    await expect(listFolder(event, '/u/123')).resolves.toEqual([])
  })
})

describe('backups folder', () => {
  const event = {} as any

  beforeEach(() => {
    session.user = { id: 'admin-1', role: 'admin' }
  })

  it.each(['backups', '/backups/', 'backups/backup.dump', 'files/private/backups', 'backups-old'])(
    'keeps even an admin out of %s',
    async (path) => {
      await expect(listFolder(event, path)).rejects.toMatchObject({ statusCode: 403 })
      await expect(deletePath(event, path)).rejects.toMatchObject({ statusCode: 403 })
    },
  )

  it('leaves a folder of that name elsewhere alone', async () => {
    await expect(listFolder(event, 'u/123/backups')).resolves.toEqual([])
  })
})

describe('storage quota', () => {
  const event = {} as any
  let cwd: string
  const privatePath = (path: string) => join(cwd, 'files', 'private', path)
  const publicPath = (path: string) => join(cwd, 'files', 'public', path)
  const file = (bytes: number) => new File(['x'.repeat(bytes)], 'f.txt')

  beforeEach(async () => {
    session.user = { id: '123' }
    cwd = await mkdtemp(join(tmpdir(), 'nuxt-base-'))
    vi.spyOn(process, 'cwd').mockReturnValue(cwd)
    await mkdir(privatePath('u/123'), { recursive: true })
    await mkdir(publicPath('u/123'), { recursive: true })
    await writeFile(privatePath('u/123/a.txt'), 'x'.repeat(600_000))
    await writeFile(publicPath('u/123/b.txt'), 'x'.repeat(300_000))
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(cwd, { recursive: true, force: true })
  })

  it('is off by default', async () => {
    await expect(uploadFile(event, file(500_000), { path: 'u/123/' })).resolves.toBeTruthy()
  })

  it('counts private and public files of the folder together', async () => {
    setConfig({ filesQuota: 1 }) // 1 MB = 1,048,576 bytes, 900,000 used
    await expect(uploadFile(event, file(100_000), { path: 'u/123/' })).resolves.toBeTruthy()
    await expect(uploadFile(event, file(100_000), { path: 'u/123/c/' })).rejects.toMatchObject({
      statusCode: 413,
    })
  })

  const MB = 1024 * 1024
  const chunkUpload = (options: Partial<Parameters<typeof uploadChunk>[1]>) =>
    uploadChunk(event, {
      chunkIndex: 0,
      totalChunks: 1,
      filename: 'big.bin',
      chunk: Buffer.alloc(MB),
      path: 'u/123/',
      isPrivate: true,
      parts: [],
      ...options,
    })

  it('applies to a chunk sent with an upload id the client made up', async () => {
    setConfig({ filesQuota: 1 })
    await expect(chunkUpload({ uploadId: crypto.randomUUID() })).rejects.toMatchObject({
      statusCode: 413,
    })
    expect(await readdir(privatePath('u/123'))).toEqual(['a.txt'])
  })

  it('counts unfinished uploads of the same folder only', async () => {
    setConfig({ filesQuota: 3, public: { files: { chunkSize: 1, maxSize: 10 } } })
    const started = (await chunkUpload({ totalChunks: 2 })) as { uploadId: string }

    await expect(chunkUpload({ chunk: Buffer.alloc(MB), totalChunks: 2 })).rejects.toMatchObject({
      statusCode: 413,
    })
    session.user = { id: '456' }
    await expect(chunkUpload({ path: 'u/456/', totalChunks: 2 })).resolves.toBeTruthy()

    session.user = { id: '123' }
    await expect(
      chunkUpload({ uploadId: started.uploadId, chunkIndex: 1, totalChunks: 2 }),
    ).resolves.toContain('big.bin')
  })

  it('rejects a chunk over the chunk size and more parts than chunks', async () => {
    setConfig({ public: { files: { chunkSize: 1, maxSize: 10 } } })
    await expect(chunkUpload({ chunk: Buffer.alloc(MB + 1) })).rejects.toMatchObject({
      statusCode: 400,
    })
    await expect(
      chunkUpload({ parts: [{ PartNumber: 1 }, { PartNumber: 2 }] }),
    ).rejects.toMatchObject({ statusCode: 400 })
  })

  it('applies to copies within the folder but not to moves', async () => {
    setConfig({ filesQuota: 1 })
    await expect(copyFiles(event, 'u/123/a.txt', 'u/123/copy.txt')).rejects.toMatchObject({
      statusCode: 413,
    })
    await copyFiles(event, 'u/123/a.txt', 'u/123/moved.txt', { deleteSrc: true })
    expect(await readdir(privatePath('u/123'))).toEqual(['moved.txt'])
  })
})
