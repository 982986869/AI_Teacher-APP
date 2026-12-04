'use client'

import { useParams } from 'next/navigation'
import { BookWorkspace } from '@/components/books/BookWorkspace'

/**
 * The AI study material of a PDF given from Student Content — the same book page as
 * Books, opened here so the teacher never leaves Student Content (sidebar stays on it).
 */
export default function StudentContentBookPage() {
  return <BookWorkspace id={String(useParams().id)} back={{ href: '/student-content', label: 'Student Content' }} allowDelete={false} />
}
