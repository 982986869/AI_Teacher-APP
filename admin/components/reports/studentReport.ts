// Shared by the Student Reports list and one student's report page.
// Server: server/src/controllers/admin/studentReports.controller.js.

export interface ReportTotals {
  activeDays: number; lastActiveAt: string | null
  lessons: number; lessonsCompleted: number; aiLessons: number
  practice: number; practiceAccuracy: number | null
  tests: number; testsAccuracy: number | null
  doubts: number; quizzes: number; quizAccuracy: number | null
  brainGym: number; homeworkDone: number; homeworkMissed: number
  studyKitOpened: number; aiMinutes: number; workItems: number
}

export const WINDOWS = [
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
]
