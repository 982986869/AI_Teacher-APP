'use client'

import { useParams } from 'next/navigation'
import { BookWorkspace } from '@/components/books/BookWorkspace'

/** One uploaded book: chapters, AI material, review, publishing, sharing. */
export default function BookPage() {
  return <BookWorkspace id={String(useParams().id)} back={{ href: '/books', label: 'All books' }} />
}
