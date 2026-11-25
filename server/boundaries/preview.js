const { spawn } = require('node:child_process')
let active = 0

// Explicit editor audition only. Never create/sync a listening session.
async function preview(req, res) {
  if (!req.user?.canUpdate) return res.sendStatus(403)
  const { getBoundaryManager } = require('./BoundaryManager')
  const episodeId = req.query.episode || null
  if (episodeId && !req.libraryItem.media.podcastEpisodes?.some(e => e.id === episodeId)) return res.sendStatus(404)
  const tracks = req.libraryItem.getTrackList(episodeId)
  const track = tracks.find(t => String(t.ino || t.index) === req.query.fileId)
  const start = Number(req.query.start), end = Number(req.query.end)
  if (!track || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > track.duration || end - start > 30) return res.sendStatus(400)
  const envelope = await getBoundaryManager().sourceEnvelope(tracks)
  if (req.query.assetRevision !== envelope.assetRevision) return res.status(409).json({ error: 'Source changed; reload before audition' })
  if (active >= 2) return res.status(429).json({ error: 'Another preview is running; retry shortly' })
  active++
  const binary = process.env.FFMPEG_PATH || getBoundaryManager().v2Bridge?.ffmpegPath || 'ffmpeg'
  const args = ['-v', 'error', '-nostdin', '-ss', String(start), '-i', track.metadata.path, '-t', String(end - start), '-vn', '-ac', '1', '-ar', '24000', '-f', 'wav', 'pipe:1']
  const child = process.platform === 'win32' ? spawn(binary, args) : spawn('/usr/bin/nice', ['-n', '10', binary, ...args])
  let settled = false
  const finish = () => { if (!settled) { settled = true; active--; clearTimeout(timer) } }
  const timer = setTimeout(() => { child.kill(); if (!res.headersSent) res.sendStatus(504); else res.destroy() }, 20000)
  res.set({ 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' })
  let bytes = 0
  child.stdout.on('data', chunk => {
    bytes += chunk.length
    if (bytes > Math.ceil((end - start) * 48000) + 64000) { child.kill(); res.destroy(); return }
    if (!res.destroyed) res.write(chunk)
  })
  child.stderr.resume()
  child.on('error', () => { finish(); if (!res.headersSent) res.sendStatus(503); else res.destroy() })
  child.on('close', code => { finish(); if (res.destroyed || res.writableEnded) return; if (code === 0) res.end(); else if (!res.headersSent) res.sendStatus(503); else res.destroy() })
  res.on('close', () => { child.kill(); finish() })
}
module.exports = { preview }
