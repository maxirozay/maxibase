import {
  createError,
  getRequestHeader,
  sendRedirect,
  setResponseStatus,
  useRuntimeConfig,
} from 'nuxt/server'
import { join, dirname, basename } from 'path'
import {
  mkdir,
  readdir,
  writeFile,
  stat,
  rm,
  appendFile,
  rename,
  readFile as fsReadFile,
  copyFile as fsCopyFile,
} from 'fs/promises'
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  GetObjectCommand,
  CopyObjectCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
  ListMultipartUploadsCommand,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import type { CompletedPart } from '@aws-sdk/client-s3'
import { checkFileAccess } from '#database/access'
import { createReadStream, createWriteStream } from 'fs'
import { pipeline } from 'stream/promises'
import { Readable } from 'stream'
import type { RequestEvent } from 'nuxt/server'
import mime from 'mime'

const MB = 1024 * 1024

// FormData sends an empty type as octet-stream, so that value means the type is unknown
function getContentType(path: string, type?: string) {
  if (type && type !== 'application/octet-stream') return type
  return mime.getType(path) || 'application/octet-stream'
}

export type FileOptions = {
  isPrivate?: boolean
}

export type UploadOptions = FileOptions & {
  path?: string
  maxAge?: number // only stored on S3 objects, local files get their headers from nginx
}

export type CopyOptions = FileOptions & {
  deleteSrc?: boolean
}

export type S3ObjectOptions = FileOptions & {
  contentType?: string
  cacheControl?: string // defaults to getCacheControl(isPrivate)
}

function fileTooLarge() {
  const { maxSize } = useRuntimeConfig().public.files
  return createError({ status: 413, message: `File too large, max ${maxSize} MB` })
}

export async function readUploadBody(event: RequestEvent, maxMB: number) {
  await requireUserSession(event)
  const length = getRequestHeader(event, 'content-length')
  if (!length) throw createError({ status: 411, message: 'Content-Length required' })
  if (Number(length) > (maxMB + 1) * MB) throw fileTooLarge()
  return event.req.formData().catch(() => undefined)
}

export async function uploadFile(
  event: RequestEvent,
  file: File,
  { path = 'files', isPrivate = true, maxAge }: UploadOptions = {},
) {
  await checkAccess(event, path, isPrivate)
  path = getUploadPath(path, isPrivate, file.name)
  await checkQuota(path, isPrivate, file.size)
  const data = Buffer.from(await file.arrayBuffer())

  let url
  if (useS3()) {
    const s3Key = getS3Key(path)
    url = await uploadToS3(s3Key, data, {
      contentType: getContentType(path, file.type),
      cacheControl: getCacheControl(isPrivate, maxAge),
      isPrivate,
    })
  } else {
    const filePath = join(process.cwd(), path)
    const folderPath = filePath.replace(/\/[^/]*$/, '')
    await mkdir(folderPath, { recursive: true })
    await writeFile(filePath, data)

    url = getFileURL(path, isPrivate)
  }
  return url
}

// Same as uploadFile but for a file the server produces itself
export async function uploadStream(
  event: RequestEvent,
  file: { stream: Readable; filename?: string; type?: string },
  { path = 'files', isPrivate = true, maxAge }: UploadOptions = {},
) {
  await checkAccess(event, path, isPrivate)
  path = getUploadPath(path, isPrivate, file.filename)
  await checkQuota(path, isPrivate, 0) // the size is only known once streamed

  if (useS3()) {
    return uploadStreamToS3(getS3Key(path), file.stream, {
      contentType: file.type || getContentType(path),
      cacheControl: getCacheControl(isPrivate, maxAge),
      isPrivate,
    })
  }

  const filePath = join(process.cwd(), path)
  await mkdir(dirname(filePath), { recursive: true })

  const tmpPath = `${filePath}.${crypto.randomUUID()}.part`
  try {
    await pipeline(file.stream, createWriteStream(tmpPath))
    await rename(tmpPath, filePath)
  } catch (error) {
    await rm(tmpPath, { force: true })
    throw error
  }

  return getFileURL(path, isPrivate)
}

export async function getPresignedUpload(
  event: RequestEvent,
  file: { name: string; type?: string; size: number },
  { path = 'files', isPrivate = true, maxAge }: UploadOptions = {},
) {
  const config = useRuntimeConfig()
  if (file.size > Number(config.public.files.maxSize) * MB) throw fileTooLarge()

  await checkAccess(event, path, isPrivate)
  path = getUploadPath(path, isPrivate, file.name)
  await checkQuota(path, isPrivate, file.size)
  const key = getS3Key(path)

  const headers: Record<string, string> = {
    'Content-Type': getContentType(path, file.type),
    'Cache-Control': getCacheControl(isPrivate, maxAge),
  }

  const command = new PutObjectCommand({
    Bucket: isPrivate ? config.s3.privateBucket : config.s3.publicBucket,
    Key: key,
    ContentType: headers['Content-Type'],
    CacheControl: headers['Cache-Control'],
    ContentLength: file.size,
  })
  const uploadUrl = await getSignedUrl(useS3()!, command, {
    expiresIn: 3600,
    signableHeaders: new Set(['content-type', 'cache-control', 'content-length']),
  })

  return { uploadUrl, headers, url: isPrivate ? getFileURL(key) : getS3URL(key) }
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isUUID(value: string) {
  return UUID_REGEX.test(value)
}

export async function uploadChunk(
  event: RequestEvent,
  {
    uploadId,
    chunkIndex,
    totalChunks,
    filename,
    type,
    chunk,
    path,
    isPrivate,
    parts,
    maxAge,
  }: {
    uploadId?: string
    chunkIndex: number
    totalChunks: number
    filename: string
    type?: string
    chunk: Buffer
    path: string
    isPrivate: boolean
    parts: CompletedPart[]
    maxAge?: number // only read on the first chunk, when the S3 upload starts
  },
) {
  if (chunkIndex < 0 || chunkIndex >= totalChunks || totalChunks < 1) {
    throw createError({ status: 400, message: 'Invalid chunk index' })
  }
  const { chunkSize, maxSize } = useRuntimeConfig().public.files
  const chunkBytes = (Number(chunkSize) || 1) * MB
  if (totalChunks > Math.ceil((Number(maxSize) * MB) / chunkBytes)) {
    throw fileTooLarge()
  }
  if (chunk.length > chunkBytes || parts.length > totalChunks) {
    throw createError({ status: 400, message: 'Invalid chunk upload' })
  }

  await checkAccess(event, path, isPrivate)
  path = getUploadPath(path, isPrivate, filename)
  // On every chunk: the client picks uploadId and totalChunks, so an earlier check proves nothing
  await checkQuota(path, isPrivate, (totalChunks - 1) * chunkBytes + chunk.length, uploadId)

  if (useS3()) {
    if (!uploadId) {
      uploadId = (await initMultipartUploadToS3(getS3Key(path), {
        contentType: getContentType(path, type),
        cacheControl: getCacheControl(isPrivate, maxAge),
        isPrivate,
      }))!
      parts = []
    }

    if (parts.length < totalChunks) {
      const part = await uploadPartToS3(getS3Key(path), chunk, {
        uploadId: uploadId!,
        partNumber: chunkIndex + 1,
        isPrivate,
      })
      if (part) parts.push(part)
      if (parts.length < totalChunks) {
        return { uploadId, parts }
      }
    }

    return completeMultipartUploadToS3(getS3Key(path), { uploadId: uploadId!, parts, isPrivate })
  }

  if (!uploadId) {
    uploadId = crypto.randomUUID()
    parts = []
  } else if (!isUUID(uploadId)) {
    throw createError({ status: 400, message: 'Invalid upload id' })
  }

  const folder = quotaFolder(removeRoot(path, isPrivate))
  const tmpDir = join(process.cwd(), 'files', 'temp', tempUploadName(uploadId, folder))
  await mkdir(tmpDir, { recursive: true })
  await writeFile(join(tmpDir, String(chunkIndex)), chunk)

  const receivedChunks = await readdir(tmpDir)
  if (receivedChunks.length < totalChunks) {
    parts = receivedChunks.map((_file, index) => ({
      PartNumber: index + 1,
    }))
    return { uploadId, parts }
  }

  const fullPath = join(process.cwd(), path)
  await mkdir(dirname(fullPath), { recursive: true })
  for (let i = 0; i < totalChunks; i++) {
    const data = await fsReadFile(join(tmpDir, String(i)))
    if (i === 0) await writeFile(fullPath, data)
    else await appendFile(fullPath, data)
  }
  await rm(tmpDir, { recursive: true, force: true })

  return getFileURL(path, isPrivate)
}

const TEMP_UPLOAD_MAX_AGE_MS = 24 * 60 * 60 * 1000

// Removes chunked uploads that were started but never finished
export async function cleanTempUploads(maxAgeMs = TEMP_UPLOAD_MAX_AGE_MS) {
  const cutoff = Date.now() - maxAgeMs

  const tempDir = join(process.cwd(), 'files', 'temp')
  const uploadIds = await readdir(tempDir).catch(() => [])
  await Promise.all(
    uploadIds.map(async (uploadId) => {
      const uploadDir = join(tempDir, uploadId)
      const stats = await stat(uploadDir)
      if (!stats.isDirectory()) return
      // A retried chunk overwrites its file without touching the folder's mtime
      const chunks = await readdir(uploadDir)
      const chunkTimes = await Promise.all(
        chunks.map(async (chunk) => (await stat(join(uploadDir, chunk))).mtimeMs),
      )
      if (Math.max(stats.mtimeMs, ...chunkTimes) < cutoff) {
        await rm(uploadDir, { recursive: true, force: true })
      }
    }),
  )

  const client = useS3()
  if (!client) return

  const config = useRuntimeConfig()
  const buckets = [...new Set([config.s3.privateBucket, config.s3.publicBucket])].filter(Boolean)
  for (const Bucket of buckets) {
    let KeyMarker: string | undefined
    let UploadIdMarker: string | undefined
    do {
      const response = await client.send(
        new ListMultipartUploadsCommand({ Bucket, KeyMarker, UploadIdMarker }),
      )
      await Promise.all(
        (response.Uploads || [])
          .filter((upload) => upload.Initiated && upload.Initiated.getTime() < cutoff)
          .map((upload) =>
            client.send(
              new AbortMultipartUploadCommand({
                Bucket,
                Key: upload.Key,
                UploadId: upload.UploadId,
              }),
            ),
          ),
      )
      KeyMarker = response.IsTruncated ? response.NextKeyMarker : undefined
      UploadIdMarker = response.IsTruncated ? response.NextUploadIdMarker : undefined
    } while (KeyMarker)
  }
}

// A name can hold %, # or ?, which would end or break the URL unencoded
function encodePath(path: string) {
  return path.split('/').map(encodeURIComponent).join('/')
}

export function getFileURL(path: string, isPrivate = true) {
  const config = useRuntimeConfig()
  const url = encodePath(removeRoot(path, isPrivate))

  if (isPrivate) {
    return config.public.url + join('/', 'api/files', url) + '?isPrivate=true'
  }
  return config.public.files.url + join('/', url)
}

export function parseRangeHeader(range: string | undefined, size: number) {
  if (!range) return null

  const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim())
  if (!match) return null

  const [, startRaw, endRaw] = match
  let start: number
  let end: number

  if (startRaw) {
    start = Number(startRaw)
    end = endRaw ? Math.min(Number(endRaw), size - 1) : size - 1
  } else {
    // `bytes=-N` asks for the last N bytes
    if (!endRaw || Number(endRaw) === 0) return 'unsatisfiable' as const
    start = Math.max(size - Number(endRaw), 0)
    end = size - 1
  }

  if (start > end || start >= size) return 'unsatisfiable' as const

  return { start, end }
}

export async function getFile(
  event: RequestEvent,
  path: string,
  {
    isPrivate = true,
    expireIn,
    redirect, // defaults to the s3.redirect config
  }: FileOptions & { expireIn?: number; redirect?: boolean } = {},
) {
  await checkAccess(event, path, isPrivate)
  path = getSecurePath(path, isPrivate)
  event.res.headers.set('X-Content-Type-Options', 'nosniff')
  event.res.headers.set('Content-Security-Policy', 'sandbox')

  const range = getRequestHeader(event, 'range')

  if (useS3()) {
    const url = await getS3SignedUrl(getS3Key(path), { expireIn, isPrivate })

    if (redirect ?? useRuntimeConfig().s3.redirect) {
      event.res.headers.set('Cache-Control', 'no-store')
      return sendRedirect(event, url, 302)
    }

    const response = await fetch(url, { headers: range ? { range } : undefined })

    if (response.status === 416) {
      const contentRange = response.headers.get('content-range')
      if (contentRange) event.res.headers.set('Content-Range', contentRange)
      throw createError({ status: 416, message: 'Range not satisfiable' })
    }
    if (response.status === 404) throw createError({ status: 404, message: 'File not found' })
    if (!response.ok) throw createError({ status: 502, message: 'Failed to fetch file' })

    const passthrough = {
      'Content-Type': response.headers.get('content-type'),
      'Content-Length': response.headers.get('content-length'),
      'Content-Range': response.headers.get('content-range'),
      'Accept-Ranges': response.headers.get('accept-ranges') || 'bytes',
    }
    for (const [name, value] of Object.entries(passthrough)) {
      if (value) event.res.headers.set(name, value)
    }
    if (response.status === 206) setResponseStatus(event, 206)

    return response.body
  }

  const fullPath = join(process.cwd(), path)

  const stats = await stat(fullPath).catch(() => null)
  if (!stats?.isFile()) {
    throw createError({ status: 404, message: 'File not found' })
  }

  event.res.headers.set('Content-Type', getContentType(fullPath))
  event.res.headers.set('Accept-Ranges', 'bytes')

  const parsedRange = parseRangeHeader(range, stats.size)
  if (parsedRange === 'unsatisfiable') {
    event.res.headers.set('Content-Range', `bytes */${stats.size}`)
    throw createError({ status: 416, message: 'Range not satisfiable' })
  }

  if (parsedRange) {
    const { start, end } = parsedRange
    setResponseStatus(event, 206)
    event.res.headers.set('Content-Range', `bytes ${start}-${end}/${stats.size}`)
    event.res.headers.set('Content-Length', String(end - start + 1))
    return Readable.toWeb(createReadStream(fullPath, { start, end }))
  }

  event.res.headers.set('Content-Length', String(stats.size))
  // h3 v2 only streams web streams
  return Readable.toWeb(createReadStream(fullPath))
}

export async function deletePath(
  event: RequestEvent,
  path: string,
  { isPrivate = true }: FileOptions = {},
) {
  await checkAccess(event, path, isPrivate)
  await removePath(path, isPrivate)
}

// The u/{id} folders of the default checkFileAccess, private and public
export async function deleteUserFiles(userId: string) {
  const { s3 } = useRuntimeConfig()
  for (const isPrivate of [true, false]) {
    if (useS3() && !(isPrivate ? s3.privateBucket : s3.publicBucket)) continue
    await removePath(`u/${userId}`, isPrivate)
  }
}

// No access check, for server code acting on its own
async function removePath(path: string, isPrivate: boolean) {
  path = getSecurePath(path, isPrivate)
  // An empty path resolves to the root folder, deleting it would wipe every file
  if (path === getSecurePath('', isPrivate)) throw invalidPath()
  if (useS3()) await deleteFromS3(path, { isPrivate })
  else {
    const localPath = join(process.cwd(), path)
    await rm(localPath, { recursive: true, force: true })
    const config = useRuntimeConfig()
    const root = isPrivate ? config.filesPrivateFolder : config.filesPublicFolder
    await deleteEmptyFolder(dirname(localPath), root)
  }
}

async function deleteEmptyFolder(directory: string, root: string) {
  try {
    if (directory === join(process.cwd(), root)) return
    const files = await readdir(directory)
    if (files.length > 0) return

    await rm(directory, { recursive: true })
    await deleteEmptyFolder(dirname(directory), root)
  } catch {}
}

type ListedFile = {
  name: string
  size: number
  updatedAt: Date
  path: string
  url: string
}

export async function listFolder(
  event: RequestEvent,
  path: string,
  { isPrivate = true }: FileOptions = {},
): Promise<ListedFile[]> {
  await checkAccess(event, path, isPrivate)
  path = getSecurePath(path, isPrivate)

  if (useS3()) return await listFromS3(path, { isPrivate })
  return listLocal(path, isPrivate)
}

async function listLocal(path: string, isPrivate: boolean): Promise<ListedFile[]> {
  const localPath = join(process.cwd(), path)
  const stats = await stat(localPath).catch(() => null)
  if (stats?.isFile()) {
    return [
      {
        name: basename(path),
        size: stats.size,
        updatedAt: stats.mtime,
        path: removeRoot(path, isPrivate),
        url: getFileURL(path, isPrivate),
      },
    ]
  }
  if (!stats?.isDirectory()) return []
  const names = await readdir(localPath)
  return (await Promise.all(names.map((name) => listLocal(join(path, name), isPrivate)))).flat()
}

export async function copyFile(
  event: RequestEvent,
  src: string,
  dest: string,
  { isPrivate = true, deleteSrc = false }: CopyOptions = {},
) {
  await checkAccess(event, src, isPrivate)
  await checkAccess(event, dest, isPrivate)
  src = getSecurePath(src, isPrivate)
  dest = getSecurePath(dest, isPrivate)
  // A copy onto itself would truncate the file, and a move would then delete it
  if (src === dest) return

  if (useS3()) return copyFromS3(src, dest, { isPrivate, deleteSrc })

  const srcPath = join(process.cwd(), src)
  const destPath = join(process.cwd(), dest)
  const stats = await stat(srcPath).catch(() => null)
  if (!stats?.isFile()) {
    throw createError({ status: 404, message: 'File not found' })
  }
  await mkdir(dirname(destPath), { recursive: true })
  await fsCopyFile(srcPath, destPath)

  if (deleteSrc) {
    await deletePath(event, removeRoot(src, isPrivate), { isPrivate })
  }
}

export async function copyFiles(
  event: RequestEvent,
  src: string,
  dest: string,
  { isPrivate = true, deleteSrc = false }: CopyOptions = {},
) {
  const files = await listFolder(event, src, { isPrivate })
  if (!files.length) throw createError({ status: 404, message: 'File not found' })
  const normalizedSrc = removeRoot(getSecurePath(src, isPrivate), isPrivate)
  const normalizedDest = removeRoot(getSecurePath(dest, isPrivate), isPrivate)
  if (normalizedDest.startsWith(`${normalizedSrc}/`)) {
    throw createError({ status: 400, message: 'Cannot copy a folder into itself.' })
  }
  if (!deleteSrc) checkCopyLimits(files)
  // A move within one folder adds nothing, into another it adds to that folder's usage
  if (!deleteSrc || quotaFolder(normalizedSrc) !== quotaFolder(normalizedDest)) {
    const size = files.reduce((total, file) => total + file.size, 0)
    await checkQuota(getSecurePath(dest, isPrivate), isPrivate, size)
  }
  return Promise.all(
    files.map((file) =>
      copyFile(
        event,
        file.path,
        join(normalizedDest, file.path.substring(normalizedSrc.length + 1)),
        { isPrivate, deleteSrc },
      ),
    ),
  )
}

// The folder a quota applies to: u/{id} or o/{id}
function quotaFolder(path: string) {
  return path.match(/^[uo]\/[^/]+/)?.[0]
}

// u-{id}_{uploadId}, so unfinished uploads count towards the quota of their folder
function tempUploadName(uploadId: string, folder?: string) {
  return folder ? `${folder.replace('/', '-')}_${uploadId}` : uploadId
}

async function tempUploadsSize(folder: string, exceptUploadId?: string) {
  const tempDir = join(process.cwd(), 'files', 'temp')
  const prefix = tempUploadName('', folder)
  let total = 0
  for (const name of await readdir(tempDir).catch(() => [])) {
    const uploadId = name.slice(prefix.length)
    if (!name.startsWith(prefix) || !isUUID(uploadId) || uploadId === exceptUploadId) continue
    const uploadDir = join(tempDir, name)
    for (const chunk of await readdir(uploadDir).catch(() => [])) {
      // another request may finish the upload and delete its chunks meanwhile
      total += await stat(join(uploadDir, chunk)).then(
        ({ size }) => size,
        () => 0,
      )
    }
  }
  return total
}

async function folderSize(folder: string) {
  const { s3 } = useRuntimeConfig()
  let total = 0
  for (const isPrivate of [true, false]) {
    if (useS3() && !(isPrivate ? s3.privateBucket : s3.publicBucket)) continue
    const path = getSecurePath(folder, isPrivate)
    const files = useS3() ? await listFromS3(path, { isPrivate }) : await listLocal(path, isPrivate)
    total += files.reduce((sum, file) => sum + file.size, 0)
  }
  return total
}

async function checkQuota(
  securePath: string,
  isPrivate: boolean,
  addedBytes: number,
  uploadId?: string, // already counted in addedBytes
) {
  const quota = Number(useRuntimeConfig().filesQuota)
  if (!quota) return
  const folder = quotaFolder(removeRoot(securePath, isPrivate))
  if (!folder) return
  const used = (await folderSize(folder)) + (await tempUploadsSize(folder, uploadId))
  if (used + addedBytes > quota * MB) {
    throw createError({ status: 413, message: `Storage quota of ${quota} MB reached.` })
  }
}

function checkCopyLimits(files: ListedFile[]) {
  const { maxFiles, maxSize } = useRuntimeConfig().filesCopy
  if (files.length > maxFiles) {
    throw createError({ status: 413, message: `Too many files to copy, max ${maxFiles}.` })
  }
  const size = files.reduce((total, file) => total + file.size, 0)
  if (size > Number(maxSize) * MB) {
    throw createError({ status: 413, message: `Files too large to copy, max ${maxSize} MB.` })
  }
}

// The access rules match on the path as stored, so `/o/x` or `files/private/o/x` cannot pass for
// another folder than the one written to
async function checkAccess(event: RequestEvent, path: string, isPrivate: boolean) {
  const securePath = removeRoot(getSecurePath(path, isPrivate), isPrivate)
  if (securePath.startsWith('backups')) {
    throw createError({ status: 403, message: 'Insufficient permissions' })
  }
  await checkFileAccess(event, securePath)
}

export function getSecurePath(path: string, isPrivate = true) {
  const config = useRuntimeConfig()
  const root = isPrivate ? config.filesPrivateFolder : config.filesPublicFolder
  let normalizedPath = path.replace(/^\/+/, '')

  if (
    normalizedPath.includes('..') ||
    normalizedPath.split('/').some((segment) => segment === '.')
  ) {
    throw invalidPath()
  }

  normalizedPath = join('/', root, removeRoot(normalizedPath, isPrivate))

  return normalizedPath.replace(/^\//, '').replace(/\/$/, '')
}

function invalidPath() {
  return createError({ status: 400, message: 'Invalid path' })
}

function getUploadPath(path: string, isPrivate: boolean, filename?: string) {
  const isFolder = path.endsWith('/')
  path = getSecurePath(path, isPrivate)
  if (!filename) return path
  if (filename.includes('..')) throw invalidPath()
  filename = cleanFilename(filename)
  if (!isFolder && (/[^/]\.[^.]+$/.test(path) || basename(path) === filename)) return path
  return join(path, filename)
}

// Keeps letters (accents too), digits, . - and _, anything else becomes a single -.
// NFC, because macOS sends é as e + accent and the same name would not match.
export function cleanFilename(filename: string) {
  const name = basename(filename)
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '-')
    .replace(/-*\.-*/g, '.')
    .replace(/\.{2,}/g, '.')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|[-.]+$/g, '')
  // Nothing left of the name, or a hidden file: keep the extension behind a visible name
  return !name || name.startsWith('.') ? `file${name}` : name
}

export function removeRoot(path: string, isPrivate = true) {
  const config = useRuntimeConfig()
  const root = isPrivate ? config.filesPrivateFolder : config.filesPublicFolder
  return path.replace(new RegExp(`^${root}/`), '')
}

// S3

let s3Client: S3Client | null = null

export const useS3 = () => {
  const config = useRuntimeConfig()

  if (!s3Client && config.s3.endpoint && config.s3.accessKeyId) {
    s3Client = new S3Client({
      region: config.s3.region,
      endpoint: config.s3.endpoint,
      credentials: {
        accessKeyId: config.s3.accessKeyId,
        secretAccessKey: config.s3.secretAccessKey,
      },
      forcePathStyle: true,
      requestChecksumCalculation: 'WHEN_REQUIRED',
    })
  }
  return s3Client
}

export function getCacheControl(isPrivate: boolean, maxAge?: number) {
  if (maxAge === 0) return 'no-store, no-cache'
  if (isPrivate) return `private, max-age=${maxAge || 3600}`
  return `public, max-age=${maxAge || 31536000}`
}

export function parseMaxAge(value?: string) {
  if (!value) return undefined
  const maxAge = Number(value)
  if (!Number.isInteger(maxAge) || maxAge < 0) {
    throw createError({ status: 400, message: 'Invalid maxAge' })
  }
  return maxAge
}

export async function uploadToS3(
  key: string,
  body: Buffer,
  {
    contentType = 'application/octet-stream',
    cacheControl,
    isPrivate = true,
  }: S3ObjectOptions = {},
) {
  const client = useS3()
  if (!client) return null

  const config = useRuntimeConfig()
  cacheControl ||= getCacheControl(isPrivate)

  await client.send(
    new PutObjectCommand({
      Bucket: isPrivate ? config.s3.privateBucket : config.s3.publicBucket,
      Key: key,
      Body: body,
      ContentType: contentType,
      CacheControl: cacheControl,
    }),
  )

  return isPrivate ? getFileURL(key) : getS3URL(key)
}

export async function uploadStreamToS3(
  key: string,
  body: Readable,
  {
    contentType = 'application/octet-stream',
    cacheControl,
    isPrivate = true,
  }: S3ObjectOptions = {},
) {
  const client = useS3()
  if (!client) return null

  const config = useRuntimeConfig()
  cacheControl ||= getCacheControl(isPrivate)
  const partSize = 5 * 1024 * 1024 // S3 minimum, only the last part may be smaller

  let uploadId: string | undefined
  const parts: CompletedPart[] = []
  let pending: Buffer[] = []
  let pendingSize = 0

  const sendPart = async (part: Buffer) => {
    if (!uploadId) {
      uploadId = (await initMultipartUploadToS3(key, { contentType, cacheControl, isPrivate }))!
    }
    const uploaded = await uploadPartToS3(key, part, {
      uploadId,
      partNumber: parts.length + 1,
      isPrivate,
    })
    if (uploaded) parts.push(uploaded)
  }

  try {
    for await (const chunk of body) {
      pending.push(chunk)
      pendingSize += chunk.length

      while (pendingSize >= partSize) {
        const merged = Buffer.concat(pending, pendingSize)
        await sendPart(merged.subarray(0, partSize))
        pending = [merged.subarray(partSize)]
        pendingSize = merged.length - partSize
      }
    }

    // Never reached a full part, so there is nothing to assemble.
    if (!uploadId) {
      return uploadToS3(key, Buffer.concat(pending, pendingSize), {
        contentType,
        cacheControl,
        isPrivate,
      })
    }

    if (pendingSize) await sendPart(Buffer.concat(pending, pendingSize))

    return completeMultipartUploadToS3(key, { uploadId, parts, isPrivate })
  } catch (error) {
    if (uploadId) {
      await client
        .send(
          new AbortMultipartUploadCommand({
            Bucket: isPrivate ? config.s3.privateBucket : config.s3.publicBucket,
            Key: key,
            UploadId: uploadId,
          }),
        )
        .catch(() => {})
    }
    throw error
  }
}

export async function initMultipartUploadToS3(
  key: string,
  {
    contentType = 'application/octet-stream',
    cacheControl,
    isPrivate = true,
  }: S3ObjectOptions = {},
) {
  const client = useS3()
  if (!client) return null

  const config = useRuntimeConfig()

  const command = new CreateMultipartUploadCommand({
    Bucket: isPrivate ? config.s3.privateBucket : config.s3.publicBucket,
    Key: key,
    ContentType: contentType,
    CacheControl: cacheControl || getCacheControl(isPrivate),
  })

  const { UploadId } = await client.send(command)
  return UploadId
}

export async function uploadPartToS3(
  key: string,
  body: Buffer,
  {
    uploadId,
    partNumber,
    isPrivate = true,
  }: FileOptions & { uploadId: string; partNumber: number },
) {
  const client = useS3()
  if (!client) return null

  const config = useRuntimeConfig()

  const response = await client.send(
    new UploadPartCommand({
      Bucket: isPrivate ? config.s3.privateBucket : config.s3.publicBucket,
      Key: key,
      Body: body,
      UploadId: uploadId,
      PartNumber: partNumber,
    }),
  )

  return { ETag: response.ETag, PartNumber: partNumber }
}

export async function completeMultipartUploadToS3(
  key: string,
  { uploadId, parts, isPrivate = true }: FileOptions & { uploadId: string; parts: CompletedPart[] },
) {
  const client = useS3()
  if (!client) return null

  const config = useRuntimeConfig()

  const command = new CompleteMultipartUploadCommand({
    Bucket: isPrivate ? config.s3.privateBucket : config.s3.publicBucket,
    Key: key,
    UploadId: uploadId,
    MultipartUpload: {
      Parts: parts,
    },
  })

  await client.send(command)
  return isPrivate ? getFileURL(key) : getS3URL(key)
}

export async function deleteFromS3(path: string, { isPrivate = true }: FileOptions = {}) {
  const client = useS3()
  if (!client) return

  const config = useRuntimeConfig()
  const bucket = isPrivate ? config.s3.privateBucket : config.s3.publicBucket

  let ContinuationToken: string | undefined
  do {
    const response = await client.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: path, ContinuationToken }),
    )
    ContinuationToken = response.NextContinuationToken

    const keys = (response.Contents || [])
      .filter((item) => item.Key === path || item.Key?.startsWith(`${path}/`))
      .map((item) => ({ Key: item.Key! }))

    if (keys.length) {
      const result = await client.send(
        new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys } }),
      )
      if (result.Errors?.length) {
        throw createError({
          status: 502,
          message: `Failed to delete ${result.Errors.length} file(s): ${result.Errors.map((e) => `${e.Key} (${e.Code})`).join(', ')}`,
        })
      }
    }
  } while (ContinuationToken)
}

export async function listFromS3(path: string, { isPrivate = true }: FileOptions = {}) {
  const client = useS3()
  if (!client) return []

  const config = useRuntimeConfig()

  let ContinuationToken: string | undefined
  const files = []
  do {
    const response = await client.send(
      new ListObjectsV2Command({
        Bucket: isPrivate ? config.s3.privateBucket : config.s3.publicBucket,
        Prefix: path,
        ContinuationToken,
      }),
    )
    ContinuationToken = response.NextContinuationToken
    files.push(
      ...(response.Contents || [])
        .filter((item) => item.Key === path || item.Key?.startsWith(`${path}/`))
        .map((item) => ({
          path: removeRoot(item.Key || '', isPrivate),
          name: item.Key?.split('/').pop() || '',
          url: isPrivate ? getFileURL(item.Key || '') : getS3URL(item.Key || ''),
          updatedAt: item.LastModified ?? new Date(0),
          size: item.Size || 0,
        })),
    )
  } while (ContinuationToken)

  return files
}

export async function copyFromS3(
  src: string,
  dest: string,
  { isPrivate = true, deleteSrc = false }: CopyOptions = {},
) {
  const client = useS3()
  if (!client) return

  const config = useRuntimeConfig()
  const bucket = isPrivate ? config.s3.privateBucket : config.s3.publicBucket
  const copySource = `/${bucket}/${src}`.split('/').map(encodeURIComponent).join('/')
  await client.send(
    new CopyObjectCommand({
      Bucket: bucket,
      Key: dest,
      CopySource: copySource,
    }),
  )
  if (deleteSrc) {
    await client.send(
      new DeleteObjectCommand({
        Bucket: bucket,
        Key: src,
      }),
    )
  }
}

export function getS3Key(path: string) {
  const key = path.replace(/\\/g, '/')
  return key.startsWith('/') ? key.substring(1) : key
}

function getS3URL(path: string) {
  const config = useRuntimeConfig()
  return `${config.public.files.url}/${encodePath(getS3Key(path))}`
}

async function getS3SignedUrl(
  key: string,
  { expireIn = 3600, isPrivate = true }: FileOptions & { expireIn?: number } = {},
): Promise<string> {
  const client = useS3()
  if (!client) return ''

  const config = useRuntimeConfig()

  const command = new GetObjectCommand({
    Bucket: isPrivate ? config.s3.privateBucket : config.s3.publicBucket,
    Key: getS3Key(key),
  })

  return await getSignedUrl(client, command, { expiresIn: expireIn })
}
