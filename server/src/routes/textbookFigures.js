'use strict'
// GET /api/textbook-figures/:id.png — one NCERT figure as an image.
//
// Public on purpose: the figures are NCERT's published book pages (not private, not
// paid content on their own), and a React Native <Image> loads a plain URL. A figure
// never changes under its id (a re-crop is a new row), so the response is cached as
// immutable and each phone downloads a figure once.
const { Router } = require('express')
const { booksService } = require('../services/textbooks.service')

const router = Router()

router.get('/:id.png', async (req, res, next) => {
  try {
    const etag = `"fig-${req.params.id}"`
    // The image under an id never changes: a client that has it needs no database read.
    if (req.headers['if-none-match'] === etag) return res.status(304).end()
    const png = await booksService.figurePng(req.params.id)
    if (!png) return res.status(404).end()
    res.setHeader('Content-Type', 'image/png')
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
    res.setHeader('ETag', etag)
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    return res.end(png)
  } catch (err) {
    // Table missing (SQL not applied yet): the app falls back to its chalk board.
    if (err && err.code === 'P2021') return res.status(404).end()
    next(err)
  }
})

module.exports = router
