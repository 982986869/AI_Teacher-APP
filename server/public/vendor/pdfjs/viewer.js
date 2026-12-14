// In-app PDF viewer (STU-023): the app opens /vendor/pdfjs/viewer.html?file=<signed /pdfs url>
// in a WebView, since an Android WebView cannot render a PDF by itself.
import * as pdfjsLib from './pdf.min.js'

pdfjsLib.GlobalWorkerOptions.workerSrc = './pdf.worker.min.js'
const msg = document.getElementById('msg')
const pages = document.getElementById('pages')
const file = new URLSearchParams(location.search).get('file')

async function run() {
  // Same-origin only: this page must never become a proxy for arbitrary URLs.
  const url = new URL(file, location.origin)
  if (url.origin !== location.origin || !url.pathname.startsWith('/pdfs/')) throw new Error('bad file')
  const doc = await pdfjsLib.getDocument({ url: url.href, isEvalSupported: false }).promise
  msg.remove()
  const scale = Math.min(2, (window.devicePixelRatio || 1) * 1.5)
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n)
    const vp = page.getViewport({ scale })
    const c = document.createElement('canvas')
    c.width = vp.width
    c.height = vp.height
    pages.appendChild(c)
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise
  }
}

run().catch((e) => {
  const expired = e && e.status === 403
  msg.textContent = expired
    ? 'This link has expired. Close and open the PDF again.'
    : 'Could not open this PDF. Check your connection and try again.'
})
