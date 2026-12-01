'use strict'
// GET /api/lesson-diagrams/:key.png         — the finished diagram (frame 0)
// GET /api/lesson-diagrams/:key/:frame.png  — one frame of it, for building it on the board
//
// Public like /api/textbook-figures: a React Native <Image> loads a plain URL, the key
// is an unguessable content hash that only ever reaches a client inside a lesson, and
// the picture under a key + frame never changes — so it is cached as immutable.
const { Router } = require('express')
const { diagramService } = require('../services/diagrams')

const router = Router()

async function send(req, res, next, frame) {
  try {
    const etag = `"dg-${req.params.key}-${frame}"`
    if (req.headers['if-none-match'] === etag) return res.status(304).end()
    const png = await diagramService.diagramPng(req.params.key, frame)
    if (!png) return res.status(404).end()
    res.setHeader('Content-Type', 'image/png')
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
    res.setHeader('ETag', etag)
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    return res.end(png)
  } catch (err) {
    // Table missing (SQL not applied yet): the app falls back to the slide's board.
    if (/42P01|does not exist/i.test(String(err && err.message))) return res.status(404).end()
    next(err)
  }
}

router.get('/:key.png', (req, res, next) => send(req, res, next, 0))
router.get('/:key/:frame.png', (req, res, next) => send(req, res, next, req.params.frame))

module.exports = router
